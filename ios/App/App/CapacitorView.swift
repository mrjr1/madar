// Conteúdo BOALI · Boali & co — Radar SP
import SwiftUI
import Capacitor
import AVFoundation
import CoreBluetooth
import MapKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        RadarBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Registra os plugins do próprio app (voz, Tripper Pod, rotas e mapa).
class RadarBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(VoiceAlertPlugin())
        bridge?.registerPluginInstance(TripperPlugin())
        bridge?.registerPluginInstance(RoutePlugin())
        bridge?.registerPluginInstance(MapPlugin())
    }
}

/// Voz dos avisos, feita para funcionar com o app em segundo plano e a tela bloqueada:
/// usa a sessão de áudio do app (modo `audio` no Info.plist), ativa só enquanto fala,
/// abaixando a música e devolvendo o volume no fim.
@objc(VoiceAlertPlugin)
public class VoiceAlertPlugin: CAPPlugin, CAPBridgedPlugin, AVSpeechSynthesizerDelegate {
    public let identifier = "VoiceAlertPlugin"
    public let jsName = "VoiceAlert"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "voices", returnType: CAPPluginReturnPromise)
    ]
    private let synth = AVSpeechSynthesizer()

    override public func load() {
        synth.usesApplicationAudioSession = true
        synth.delegate = self
    }

    @objc func speak(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let voiceId = call.getString("voice")
        let flush = call.getBool("flush") ?? false
        let rate = Float(call.getDouble("rate") ?? 1.0)
        DispatchQueue.main.async {
            let session = AVAudioSession.sharedInstance()
            try? session.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
            try? session.setActive(true)
            if flush { self.synth.stopSpeaking(at: .immediate) }
            let u = AVSpeechUtterance(string: text)
            if let id = voiceId, let v = AVSpeechSynthesisVoice(identifier: id) { u.voice = v } else { u.voice = AVSpeechSynthesisVoice(language: "pt-BR") }
            u.rate = AVSpeechUtteranceDefaultSpeechRate * rate
            self.synth.speak(u)
            call.resolve()
        }
    }

    @objc func voices(_ call: CAPPluginCall) {
        let list = AVSpeechSynthesisVoice.speechVoices().map { v -> [String: Any] in
            ["id": v.identifier, "name": v.name, "lang": v.language, "quality": v.quality.rawValue]
        }
        call.resolve(["voices": list])
    }

    public func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { release() }
    public func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { release() }

    private func release() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            if !self.synth.isSpeaking {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
    }
}

// MARK: - Tripper Pod

/// Conexão Bluetooth com o Tripper Pod da Royal Enfield (aparece como "RE_DISP").
/// - O celular conecta no serviço "Wireless UART" da NXP e escreve pacotes de 20 bytes.
/// - O Pod exige que o celular também ofereça o mesmo serviço como servidor GATT (canal de volta);
///   sem ele, o Pod derruba a conexão em 1 ou 2 segundos.
/// - O Pod derruba a conexão se ficar ~5 s sem receber nada: este plugin repete a tela atual
///   (ou um "ping") a cada 1,5 s, também com o app em segundo plano.
/// - Depois do primeiro pareamento, deixa uma conexão pendente com o Pod: o iOS conecta sozinho
///   quando a moto é ligada, mesmo com a tela bloqueada.
/// A página monta as telas (core.js › Tripper) e chama setScreen; aqui só se envia e repete.
@objc(TripperPlugin)
public class TripperPlugin: CAPPlugin, CAPBridgedPlugin, CBCentralManagerDelegate, CBPeripheralDelegate, CBPeripheralManagerDelegate {
    public let identifier = "TripperPlugin"
    public let jsName = "Tripper"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sendPin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setScreen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    private static let serviceUUID = CBUUID(string: "01FF0100-BA5E-F4EE-5CA1-EB1E5E4B1CE0")
    private static let charUUID = CBUUID(string: "01FF0101-BA5E-F4EE-5CA1-EB1E5E4B1CE0")
    private static let podName = "RE_DISP"
    private static let keyPaired = "tripper.paired", keyId = "tripper.id"

    private let q = DispatchQueue(label: "tripper.ble")
    private var central: CBCentralManager?
    private var server: CBPeripheralManager?
    private var serviceAdded = false
    private var enabled = false
    private var pod: CBPeripheral?
    private var ch: CBCharacteristic?
    private var writeType: CBCharacteristicWriteType = .withoutResponse
    private var waitingAck = false
    private var linkUp = false          // handshake enviado: a partir daqui o keepalive roda
    private var outbox: [[UInt8]] = []
    private var screen: [UInt8]?        // tela atual, repetida no keepalive (nil = relógio do Pod)
    private var lastWrite = Date.distantPast
    private var timer: DispatchSourceTimer?
    private var state = "desligado"
    private var session = 0             // invalida os passos atrasados de uma conexão que caiu

    // ---------- pacotes fixos ----------
    private static func crc(_ b: [UInt8]) -> UInt16 {
        var c: UInt16 = 0xFFFF
        for x in b.prefix(18) {
            c ^= UInt16(x) << 8
            for _ in 0..<8 { c = (c & 0x8000) != 0 ? (c << 1) ^ 0x1021 : c << 1 }
        }
        return c
    }
    private static func packet(_ head: [UInt8]) -> [UInt8] {
        var p = head + [UInt8](repeating: 0, count: max(0, 18 - head.count))
        p = Array(p.prefix(18))
        let c = crc(p)
        return p + [UInt8(c >> 8), UInt8(c & 0xFF)]
    }
    private static let showPin = packet([0x21, 0x01])   // novo aparelho: o Pod mostra um PIN
    private static let resume = packet([0x21, 0x00])    // já pareado
    private static let ping = packet([0x03])
    private static func timeNow() -> [UInt8] {
        let c = Calendar.current.dateComponents([.hour, .minute], from: Date())
        return packet([0x50, UInt8(c.hour ?? 0), UInt8(c.minute ?? 0)])
    }

    // ---------- métodos chamados pela página ----------
    @objc func start(_ call: CAPPluginCall) {
        q.async {
            self.enabled = true
            if self.central == nil {
                self.central = CBCentralManager(delegate: self, queue: self.q, options: [CBCentralManagerOptionShowPowerAlertKey: true])
                self.server = CBPeripheralManager(delegate: self, queue: self.q, options: nil)
                self.setState("ligando o Bluetooth")
            } else { self.connectFlow() }
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        q.async { self.enabled = false; self.teardown(); self.setState("desligado"); call.resolve() }
    }

    @objc func forget(_ call: CAPPluginCall) {
        q.async {
            UserDefaults.standard.removeObject(forKey: Self.keyPaired)
            UserDefaults.standard.removeObject(forKey: Self.keyId)
            self.teardown()
            if self.enabled { self.connectFlow() } else { self.setState("desligado") }
            call.resolve()
        }
    }

    @objc func sendPin(_ call: CAPPluginCall) {
        let pin = (call.getString("pin") ?? "").trimmingCharacters(in: .whitespaces)
        q.async {
            guard self.ch != nil, !pin.isEmpty else { call.reject("Tripper não está conectado"); return }
            self.enqueue(Self.packet([0x20] + Array(pin.utf8.prefix(6))))
            UserDefaults.standard.set(true, forKey: Self.keyPaired)
            let s = self.session
            self.q.asyncAfter(deadline: .now() + 0.3) {
                guard s == self.session else { return }
                self.enqueue(Self.timeNow()); self.setState("conectado")
            }
            call.resolve()
        }
    }

    /// bytes: 20 números (tela pronta, com CRC) ou null para voltar ao relógio do Pod.
    @objc func setScreen(_ call: CAPPluginCall) {
        let arr = call.getArray("bytes")?.compactMap { ($0 as? NSNumber)?.intValue }
        q.async {
            if let a = arr, a.count == 20 {
                let p = a.map { UInt8(truncatingIfNeeded: $0) }
                if p != self.screen {
                    self.screen = p
                    self.outbox.removeAll { $0.count == 20 && $0[0] == 0x10 } // tela velha na fila não vale mais
                    if self.linkUp && self.state == "conectado" { self.enqueue(p) }
                }
            } else {
                // O Pod não tem comando para voltar ao relógio: ele cai em ~5 s e a reconexão volta no relógio.
                self.screen = nil
            }
            call.resolve()
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        q.async { call.resolve(["state": self.state, "paired": UserDefaults.standard.bool(forKey: Self.keyPaired)]) }
    }

    // ---------- conexão ----------
    private func setState(_ s: String) {
        state = s
        notifyListeners("state", data: ["state": s, "paired": UserDefaults.standard.bool(forKey: Self.keyPaired)])
    }
    private func log(_ s: String) { notifyListeners("log", data: ["line": s]) }

    private func connectFlow() {
        guard enabled, let c = central, c.state == .poweredOn, serviceAdded else { return }
        if let p = pod, p.state == .connected || p.state == .connecting { return }
        if let s = UserDefaults.standard.string(forKey: Self.keyId), let id = UUID(uuidString: s),
           let p = c.retrievePeripherals(withIdentifiers: [id]).first {
            // conexão pendente: não expira, o iOS completa quando a moto ligar
            pod = p; p.delegate = self
            c.connect(p, options: nil)
            setState("esperando a moto")
        } else {
            setState("procurando")
        }
        // procura também pelo nome (primeira vez, ou se o Pod mudou de identificador)
        if !c.isScanning { c.scanForPeripherals(withServices: nil, options: nil) }
    }

    private func teardown() {
        session += 1
        if let c = central {
            if c.isScanning { c.stopScan() }
            if let p = pod { c.cancelPeripheralConnection(p) }
        }
        resetLink()
        pod = nil
    }

    private func resetLink() {
        session += 1
        timer?.cancel(); timer = nil
        ch = nil; linkUp = false; waitingAck = false; outbox.removeAll()
    }

    public func centralManagerDidUpdateState(_ c: CBCentralManager) {
        switch c.state {
        case .poweredOn: connectFlow()
        case .unauthorized: setState("sem permissão de Bluetooth")
        case .poweredOff: resetLink(); setState("Bluetooth desligado")
        default: break
        }
    }

    public func centralManager(_ c: CBCentralManager, didDiscover p: CBPeripheral, advertisementData ad: [String: Any], rssi: NSNumber) {
        let name = (ad[CBAdvertisementDataLocalNameKey] as? String) ?? p.name ?? ""
        guard name == Self.podName else { return }
        if let cur = pod, cur.identifier == p.identifier, cur.state != .disconnected { c.stopScan(); return }
        c.stopScan()
        if let cur = pod, cur.identifier != p.identifier { c.cancelPeripheralConnection(cur) }
        pod = p; p.delegate = self
        UserDefaults.standard.set(p.identifier.uuidString, forKey: Self.keyId)
        log("Tripper encontrado, conectando")
        setState("conectando")
        c.connect(p, options: nil)
    }

    public func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
        if c.isScanning { c.stopScan() }
        UserDefaults.standard.set(p.identifier.uuidString, forKey: Self.keyId)
        setState("conectando")
        p.discoverServices([Self.serviceUUID])
    }

    public func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        log("falha ao conectar: \(error?.localizedDescription ?? "?")")
        retry()
    }

    public func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        log("Tripper desconectou: \(error?.localizedDescription ?? "ok")")
        resetLink()
        retry()
    }

    private func retry() {
        resetLink()
        guard enabled else { return }
        setState("esperando a moto")
        q.asyncAfter(deadline: .now() + 1) { self.connectFlow() }
    }

    public func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        guard let s = p.services?.first(where: { $0.uuid == Self.serviceUUID }) else {
            log("serviço do Tripper não encontrado"); central?.cancelPeripheralConnection(p); return
        }
        p.discoverCharacteristics([Self.charUUID], for: s)
    }

    public func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
        guard let c = s.characteristics?.first(where: { $0.uuid == Self.charUUID }) else {
            log("canal do Tripper não encontrado"); central?.cancelPeripheralConnection(p); return
        }
        ch = c
        writeType = c.properties.contains(.writeWithoutResponse) ? .withoutResponse : .withResponse
        startTimer()
        // o Pod precisa de ~200 ms depois da conexão antes do primeiro pacote
        let sess = session
        q.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self = self, sess == self.session else { return }
            self.handshake()
        }
    }

    private func handshake() {
        linkUp = true
        let sess = session
        if UserDefaults.standard.bool(forKey: Self.keyPaired) {
            enqueue(Self.resume)
            q.asyncAfter(deadline: .now() + 0.2) {
                guard sess == self.session else { return }
                self.enqueue(Self.timeNow())
                self.q.asyncAfter(deadline: .now() + 0.15) {
                    guard sess == self.session else { return }
                    self.enqueue(Self.ping); self.enqueue(Self.ping)
                    if let sc = self.screen { self.enqueue(sc) }
                    self.setState("conectado")
                }
            }
        } else {
            enqueue(Self.showPin)
            setState("pin")
        }
    }

    // ---------- envio: fila com 60 ms entre pacotes + keepalive ----------
    private func enqueue(_ p: [UInt8]) { if outbox.count > 8 { outbox.removeFirst() }; outbox.append(p) }

    private func startTimer() {
        timer?.cancel()
        let t = DispatchSource.makeTimerSource(queue: q)
        t.schedule(deadline: .now() + 0.06, repeating: 0.06)
        t.setEventHandler { [weak self] in self?.pump() }
        t.resume(); timer = t
    }

    private func pump() {
        guard let p = pod, let c = ch, p.state == .connected else { return }
        if outbox.isEmpty && linkUp && Date().timeIntervalSince(lastWrite) >= 1.5 {
            let sc = state == "conectado" ? screen : nil // esperando o PIN: só ping
            outbox.append(sc ?? Self.ping) // a tela ativa precisa ser repetida, senão o Pod cai
        }
        guard !outbox.isEmpty, !waitingAck else { return }
        if writeType == .withoutResponse && !p.canSendWriteWithoutResponse { return }
        let pkt = outbox.removeFirst()
        p.writeValue(Data(pkt), for: c, type: writeType)
        if writeType == .withResponse { waitingAck = true }
        lastWrite = Date()
    }

    public func peripheral(_ p: CBPeripheral, didWriteValueFor c: CBCharacteristic, error: Error?) {
        waitingAck = false
        if let e = error { log("erro ao escrever: \(e.localizedDescription)") }
    }

    // ---------- servidor GATT local (canal de volta que o Pod exige) ----------
    public func peripheralManagerDidUpdateState(_ m: CBPeripheralManager) {
        guard m.state == .poweredOn, !serviceAdded else { return }
        let c = CBMutableCharacteristic(type: Self.charUUID, properties: [.write, .writeWithoutResponse], value: nil, permissions: [.writeable])
        let s = CBMutableService(type: Self.serviceUUID, primary: true)
        s.characteristics = [c]
        m.add(s)
    }

    public func peripheralManager(_ m: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        if let e = error { log("erro no canal de volta: \(e.localizedDescription)"); return }
        serviceAdded = true
        connectFlow()
    }

    public func peripheralManager(_ m: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for r in requests {
            if let v = r.value { log("Pod → celular: " + v.map { String(format: "%02X", $0) }.joined(separator: " ")) }
        }
        if let first = requests.first { m.respond(to: first, withResult: .success) }
    }
}

// MARK: - Busca de destino e rotas (Apple Maps)

/// Busca lugares e calcula a rota de carro/moto com o MapKit (grátis, sem chave).
/// Devolve os passos com texto, distância e pontos; a página transforma em setas (core.js › navBuild).
@objc(RoutePlugin)
public class RoutePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RoutePlugin"
    public let jsName = "Route"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "search", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "route", returnType: CAPPluginReturnPromise)
    ]
    private var searching: MKLocalSearch?
    private var directions: MKDirections?

    @objc func search(_ call: CAPPluginCall) {
        let query = call.getString("query") ?? ""
        let lat = call.getDouble("lat") ?? -23.5505, lng = call.getDouble("lng") ?? -46.6333
        DispatchQueue.main.async {
            self.searching?.cancel()
            let req = MKLocalSearch.Request()
            req.naturalLanguageQuery = query
            req.region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: lat, longitude: lng), latitudinalMeters: 80000, longitudinalMeters: 80000)
            let s = MKLocalSearch(request: req)
            self.searching = s
            s.start { resp, err in
                guard let items = resp?.mapItems, !items.isEmpty else {
                    call.reject(err?.localizedDescription ?? "Nada encontrado"); return
                }
                var out: [[String: Any]] = []
                for it in items.prefix(12) {
                    let c = it.placemark.coordinate
                    out.append(["name": it.name ?? "", "address": it.placemark.title ?? "", "lat": c.latitude, "lng": c.longitude])
                }
                call.resolve(["results": out])
            }
        }
    }

    @objc func route(_ call: CAPPluginCall) {
        guard let fLat = call.getDouble("fromLat"), let fLng = call.getDouble("fromLng"),
              let tLat = call.getDouble("toLat"), let tLng = call.getDouble("toLng") else {
            call.reject("Faltam as coordenadas"); return
        }
        let avoidTolls = call.getBool("avoidTolls") ?? false
        let avoidHighways = call.getBool("avoidHighways") ?? false
        DispatchQueue.main.async {
            self.directions?.cancel()
            let req = MKDirections.Request()
            req.source = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: fLat, longitude: fLng)))
            req.destination = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: tLat, longitude: tLng)))
            req.transportType = .automobile
            req.requestsAlternateRoutes = false
            req.tollPreference = avoidTolls ? .avoid : .any
            req.highwayPreference = avoidHighways ? .avoid : .any
            let d = MKDirections(request: req)
            self.directions = d
            d.calculate { resp, err in
                guard let r = resp?.routes.first else {
                    call.reject(err?.localizedDescription ?? "Rota não encontrada"); return
                }
                var steps: [[String: Any]] = []
                for st in r.steps {
                    let n = st.polyline.pointCount
                    var cs = [CLLocationCoordinate2D](repeating: CLLocationCoordinate2D(latitude: 0, longitude: 0), count: n)
                    st.polyline.getCoordinates(&cs, range: NSRange(location: 0, length: n))
                    var pts: [Double] = []
                    pts.reserveCapacity(n * 2)
                    for c in cs { pts.append(c.latitude); pts.append(c.longitude) }
                    steps.append(["text": st.instructions, "dist": st.distance, "pts": pts])
                }
                call.resolve(["distance": r.distance, "time": r.expectedTravelTime, "name": r.name, "steps": steps])
            }
        }
    }
}

// MARK: - Mapa

/// Mapa do Apple Maps por cima da página, num retângulo que a página informa (fica preso no topo da tela).
/// Mostra a rota em azul, o destino e a posição, com o mapa girando no rumo da moto.
@objc(MapPlugin)
public class MapPlugin: CAPPlugin, CAPBridgedPlugin, MKMapViewDelegate {
    public let identifier = "MapPlugin"
    public let jsName = "MapView"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPosition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRadars", returnType: CAPPluginReturnPromise)
    ]
    private var radars: [RadarPin] = []
    private var map: MKMapView?
    private let me = MKPointAnnotation()
    private var meAdded = false
    private var dest: MKPointAnnotation?
    private var line: MKPolyline?

    @objc func show(_ call: CAPPluginCall) {
        let top = CGFloat(call.getDouble("top") ?? 60), left = CGFloat(call.getDouble("left") ?? 12)
        let width = CGFloat(call.getDouble("width") ?? 300), height = CGFloat(call.getDouble("height") ?? 300)
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController?.view else { call.reject("sem tela"); return }
            let m: MKMapView
            if let cur = self.map { m = cur } else {
                m = MKMapView(frame: .zero)
                m.delegate = self
                m.overrideUserInterfaceStyle = .dark
                m.showsCompass = false
                m.showsTraffic = true
                m.layer.cornerRadius = 22
                m.clipsToBounds = true
                host.addSubview(m)
                self.map = m
            }
            m.frame = CGRect(x: left, y: top, width: width, height: height)
            m.isHidden = false
            call.resolve()
        }
    }

    @objc func hide(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.map?.isHidden = true; call.resolve() }
    }

    /// pts: [lat, lng, lat, lng, ...] da rota; sem pts, apaga a rota.
    @objc func setRoute(_ call: CAPPluginCall) {
        let flat = call.getArray("pts")?.compactMap { ($0 as? NSNumber)?.doubleValue } ?? []
        let dLat = call.getDouble("destLat"), dLng = call.getDouble("destLng"), name = call.getString("name")
        DispatchQueue.main.async {
            guard let m = self.map else { call.resolve(); return }
            if let l = self.line { m.removeOverlay(l); self.line = nil }
            if let d = self.dest { m.removeAnnotation(d); self.dest = nil }
            if flat.count >= 4 {
                var cs: [CLLocationCoordinate2D] = []
                cs.reserveCapacity(flat.count / 2)
                var i = 0
                while i + 1 < flat.count { cs.append(CLLocationCoordinate2D(latitude: flat[i], longitude: flat[i + 1])); i += 2 }
                let l = MKPolyline(coordinates: cs, count: cs.count)
                self.line = l
                m.addOverlay(l)
                if let la = dLat, let lo = dLng {
                    let d = MKPointAnnotation()
                    d.coordinate = CLLocationCoordinate2D(latitude: la, longitude: lo)
                    d.title = name
                    self.dest = d
                    m.addAnnotation(d)
                }
                if !self.meAdded { // sem posição ainda: mostra a rota inteira
                    m.setVisibleMapRect(l.boundingMapRect, edgePadding: UIEdgeInsets(top: 30, left: 30, bottom: 30, right: 30), animated: false)
                }
            }
            call.resolve()
        }
    }

    @objc func setPosition(_ call: CAPPluginCall) {
        guard let lat = call.getDouble("lat"), let lng = call.getDouble("lng") else { call.resolve(); return }
        let heading = call.getDouble("heading") ?? 0, speed = call.getDouble("speed") ?? 0
        DispatchQueue.main.async {
            guard let m = self.map, !m.isHidden else { call.resolve(); return }
            let c = CLLocationCoordinate2D(latitude: lat, longitude: lng)
            self.me.coordinate = c
            if !self.meAdded { m.addAnnotation(self.me); self.meAdded = true }
            // mais rápido, mais de longe; o mapa gira para o rumo ficar para cima
            let dist = min(1800.0, 550.0 + max(0, speed) * 45.0)
            let cam = MKMapCamera(lookingAtCenter: c, fromDistance: dist, pitch: 40, heading: heading)
            m.setCamera(cam, animated: true)
            call.resolve()
        }
    }

    public func mapView(_ mapView: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
        if let l = overlay as? MKPolyline {
            let r = MKPolylineRenderer(polyline: l)
            r.strokeColor = UIColor.systemBlue
            r.lineWidth = 7
            r.lineCap = .round
            r.lineJoin = .round
            return r
        }
        return MKOverlayRenderer(overlay: overlay)
    }

    /// radars: [{ lat, lng, kind (0 fixo, 1 trecho, 2 semáforo), lim }] — troca todos os marcadores de radar.
    @objc func setRadars(_ call: CAPPluginCall) {
        let list = call.getArray("radars")?.compactMap { $0 as? [String: Any] } ?? []
        DispatchQueue.main.async {
            guard let m = self.map else { call.resolve(); return }
            m.removeAnnotations(self.radars)
            var pins: [RadarPin] = []
            for r in list {
                guard let la = (r["lat"] as? NSNumber)?.doubleValue, let lo = (r["lng"] as? NSNumber)?.doubleValue else { continue }
                let p = RadarPin()
                p.coordinate = CLLocationCoordinate2D(latitude: la, longitude: lo)
                p.kind = (r["kind"] as? NSNumber)?.intValue ?? 0
                p.lim = (r["lim"] as? NSNumber)?.intValue ?? 0
                p.title = p.kind == 1 ? "Radar de trecho" : p.kind == 2 ? "Radar de semáforo" : "Radar"
                pins.append(p)
            }
            self.radars = pins
            m.addAnnotations(pins)
            call.resolve()
        }
    }

    public func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
        if let r = annotation as? RadarPin {
            let id = "radar"
            let v = (mapView.dequeueReusableAnnotationView(withIdentifier: id) as? MKMarkerAnnotationView) ?? MKMarkerAnnotationView(annotation: r, reuseIdentifier: id)
            v.annotation = r
            v.markerTintColor = r.kind == 1 ? UIColor.systemOrange : r.kind == 2 ? UIColor.systemPurple : UIColor.systemRed
            v.glyphText = r.lim > 0 ? String(r.lim) : "!"
            v.glyphImage = nil
            v.titleVisibility = .hidden
            v.displayPriority = .defaultHigh
            return v
        }
        guard annotation === me else { return nil }
        let id = "me"
        let v = mapView.dequeueReusableAnnotationView(withIdentifier: id) ?? MKAnnotationView(annotation: annotation, reuseIdentifier: id)
        v.annotation = annotation
        let cfg = UIImage.SymbolConfiguration(pointSize: 30, weight: .bold)
        v.image = UIImage(systemName: "location.north.circle.fill", withConfiguration: cfg)?.withTintColor(.systemBlue, renderingMode: .alwaysOriginal)
        v.displayPriority = .required
        return v
    }
}

/// Marcador de radar no mapa: vermelho (fixo), laranja (trecho) ou roxo (semáforo), com o limite dentro.
class RadarPin: MKPointAnnotation {
    var kind = 0
    var lim = 0
}
