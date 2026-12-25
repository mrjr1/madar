// Conteúdo BOALI · Boali & co — Radar SP
import SwiftUI
import Capacitor
import AVFoundation
import CoreBluetooth
import MapKit
import CallKit
import ActivityKit
import WebKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        RadarBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Registra os plugins do próprio app (voz, Tripper Pod, rotas e mapa).
class RadarBridgeViewController: CAPBridgeViewController {
    /// WebView própria, que deixa o toque passar para o mapa atrás da página (ver PassWebView).
    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        PassWebView(frame: frame, configuration: configuration)
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(VoiceAlertPlugin())
        bridge?.registerPluginInstance(TripperPlugin())
        bridge?.registerPluginInstance(RoutePlugin())
        bridge?.registerPluginInstance(MapPlugin())
        bridge?.registerPluginInstance(InboxPlugin())
        bridge?.registerPluginInstance(TripLogPlugin())
        bridge?.registerPluginInstance(CallsPlugin())
        bridge?.registerPluginInstance(LivePlugin())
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
        let gas = call.getString("poi") == "gas" // só postos de combustível, numa região menor
        DispatchQueue.main.async {
            self.searching?.cancel()
            let req = MKLocalSearch.Request()
            req.naturalLanguageQuery = query
            let span: CLLocationDistance = gas ? 30000 : 80000
            req.region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: lat, longitude: lng), latitudinalMeters: span, longitudinalMeters: span)
            if gas {
                req.resultTypes = .pointOfInterest
                req.pointOfInterestFilter = MKPointOfInterestFilter(including: [.gasStation])
            }
            let s = MKLocalSearch(request: req)
            self.searching = s
            s.start { resp, err in
                guard let items = resp?.mapItems, !items.isEmpty else {
                    call.reject(err?.localizedDescription ?? "Nada encontrado"); return
                }
                var out: [[String: Any]] = []
                for it in items.prefix(gas ? 25 : 12) {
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
        let alternatives = call.getBool("alternatives") ?? false
        DispatchQueue.main.async {
            self.directions?.cancel()
            let req = MKDirections.Request()
            req.source = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: fLat, longitude: fLng)))
            req.destination = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: tLat, longitude: tLng)))
            req.transportType = .automobile
            req.requestsAlternateRoutes = alternatives // a página mostra as opções (até 3) para a pessoa escolher
            req.tollPreference = avoidTolls ? .avoid : .any
            req.highwayPreference = avoidHighways ? .avoid : .any
            let d = MKDirections(request: req)
            self.directions = d
            d.calculate { resp, err in
                guard let all = resp?.routes, let r = all.first else {
                    call.reject(err?.localizedDescription ?? "Rota não encontrada"); return
                }
                // a primeira rota vai também nos campos de sempre; "routes" traz todas, a primeira incluída
                var out = RoutePlugin.pack(r)
                out["routes"] = all.prefix(3).map { RoutePlugin.pack($0) }
                call.resolve(out)
            }
        }
    }

    /// Uma rota como a página espera: distância, tempo, nome e os passos com texto, distância e pontos.
    private static func pack(_ r: MKRoute) -> [String: Any] {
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
        return ["distance": r.distance, "time": r.expectedTravelTime, "name": r.name, "steps": steps]
    }
}

// MARK: - Destino vindo de outro app

/// Recebe destinos de fora: o "Compartilhar → Seta a Seta" (a extensão abre setaaseta://ir?…) e o endereço copiado.
/// A página decide o que fazer com o texto ou link (core.js › sharedPlace); aqui só entra e sai dado.
@objc(InboxPlugin)
public class InboxPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "InboxPlugin"
    public let jsName = "Inbox"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resolve", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "paste", returnType: CAPPluginReturnPromise)
    ]
    /// O que chegou e a página ainda não buscou (o link pode chegar antes de a página carregar).
    private static var queue: [[String: String]] = []
    private static weak var shared: InboxPlugin?
    private static let seenKey = "inboxClipSeen"

    /// Chamado pelo App.swift para todo link que abre o app. Devolve false se o link não for nosso.
    static func receive(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "setaaseta" else { return false }
        var item: [String: String] = [:]
        for q in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] {
            if let v = q.value, !v.isEmpty { item[q.name] = v }
        }
        if !item.isEmpty {
            queue.append(item)
            shared?.notifyListeners("open", data: [:])
        }
        return true
    }

    override public func load() {
        InboxPlugin.shared = self
        NotificationCenter.default.addObserver(self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc func take(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let items = InboxPlugin.queue
            InboxPlugin.queue = []
            call.resolve(["items": items])
        }
    }

    /// Segue um link curto (maps.app.goo.gl, maps.apple/p/…) e devolve o endereço final, que traz o lugar.
    @objc func resolve(_ call: CAPPluginCall) {
        guard var comp = URLComponents(string: call.getString("url") ?? ""), comp.scheme == "http" || comp.scheme == "https" else {
            call.reject("Link inválido"); return
        }
        comp.scheme = "https"
        guard let url = comp.url else { call.reject("Link inválido"); return }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        req.httpMethod = "GET"
        URLSession.shared.dataTask(with: req) { _, resp, err in
            guard let fin = resp?.url else { call.reject(err?.localizedDescription ?? "Sem resposta"); return }
            call.resolve(["url": fin.absoluteString])
        }.resume()
    }

    @objc private func becameActive() { checkClip(nil) }

    /// Há um endereço ou link copiado que ainda não foi oferecido? Só olha o tipo do conteúdo,
    /// sem ler o texto, para o iOS não mostrar o pedido de "Colar" antes de a pessoa querer.
    @objc func clip(_ call: CAPPluginCall) { checkClip(call) }

    private func checkClip(_ call: CAPPluginCall?) {
        DispatchQueue.main.async {
            let pb = UIPasteboard.general, n = pb.changeCount
            guard pb.hasStrings || pb.hasURLs else { call?.resolve(["kind": "", "has": false]); return }
            if call == nil && UserDefaults.standard.integer(forKey: InboxPlugin.seenKey) == n { return }
            pb.detectPatterns(for: [\.postalAddresses, \.links]) { result in
                var kind = ""
                if case .success(let found) = result {
                    kind = found.contains(\.postalAddresses) ? "address" : found.contains(\.links) ? "link" : ""
                }
                DispatchQueue.main.async {
                    if let call = call { call.resolve(["kind": kind, "has": true]); return }
                    UserDefaults.standard.set(n, forKey: InboxPlugin.seenKey)
                    if !kind.isEmpty { self.notifyListeners("clip", data: ["kind": kind], retainUntilConsumed: true) }
                }
            }
        }
    }

    /// Lê o texto copiado. É aqui que o iOS pergunta "Permitir Colar" (a não ser que esteja liberado nos Ajustes).
    @objc func paste(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let pb = UIPasteboard.general
            call.resolve(["text": pb.string ?? pb.url?.absoluteString ?? ""])
        }
    }
}

// MARK: - Chamada recebida

/// Conteúdo BOALI · Boali & co — avisa a página quando há uma chamada tocando, para o Tripper Pod mostrar o telefone.
/// Usa o CXCallObserver, que só informa o estado da chamada (tocando, atendida, encerrada): não dá número nem nome,
/// e não pede permissão. Funciona com o app em segundo plano enquanto o GPS ou o Bluetooth o mantêm acordado.
@objc(CallsPlugin)
public class CallsPlugin: CAPPlugin, CAPBridgedPlugin, CXCallObserverDelegate {
    public let identifier = "CallsPlugin"
    public let jsName = "Calls"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]
    private let observer = CXCallObserver()

    override public func load() {
        observer.setDelegate(self, queue: DispatchQueue.main)
    }

    private func state() -> [String: Any] {
        let calls = observer.calls
        return ["ringing": calls.contains { !$0.isOutgoing && !$0.hasConnected && !$0.hasEnded },
                "active": calls.contains { $0.hasConnected && !$0.hasEnded }]
    }

    public func callObserver(_ callObserver: CXCallObserver, callChanged call: CXCall) {
        notifyListeners("call", data: state())
    }

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.state()) }
    }
}

// MARK: - Atividade ao Vivo (tela bloqueada e Dynamic Island)

/// Conteúdo BOALI · Boali & co — mostra a próxima manobra (ou o próximo radar) na tela bloqueada e na Dynamic Island.
/// A página manda o conteúdo pronto (set) e encerra (end); a extensão "Live" desenha (Live/LiveWidget.swift).
/// O iOS só deixa COMEÇAR uma atividade com o app na frente; depois disso ela pode ser atualizada em segundo plano.
/// Precisa do iOS 16.2; em versões anteriores, set responde ok = false e nada aparece.
@objc(LivePlugin)
public class LivePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivePlugin"
    public let jsName = "Live"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise)
    ]

    @objc func set(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.resolve(["ok": false, "why": "iOS antigo"]); return }
        let dest = call.getString("dest") ?? ""
        let state = SetaLiveAttributes.ContentState(
            arrow: call.getString("arrow") ?? "", dist: call.getString("dist") ?? "", text: call.getString("text") ?? "",
            eta: call.getString("eta") ?? "", radar: call.getString("radar") ?? "", over: call.getBool("over") ?? false)
        Task {
            let why = await LiveHolder.shared.set(dest: dest, state: state)
            call.resolve(["ok": why.isEmpty, "why": why])
        }
    }

    @objc func end(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.resolve(); return }
        Task { await LiveHolder.shared.end(); call.resolve() }
    }
}

/// Guarda a atividade em curso. Uma só por vez: se o destino muda, a anterior é encerrada e outra começa.
@available(iOS 16.2, *)
actor LiveHolder {
    static let shared = LiveHolder()
    private var activity: Activity<SetaLiveAttributes>?

    /// Devolve "" se deu certo, ou o motivo de não ter mostrado.
    func set(dest: String, state: SetaLiveAttributes.ContentState) async -> String {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "Atividades ao Vivo desligadas nos Ajustes" }
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(180))
        if let a = activity, a.activityState == .active, a.attributes.dest == dest {
            await a.update(content)
            return ""
        }
        for a in Activity<SetaLiveAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) } // a anterior, ou sobra de outra execução
        activity = nil
        do {
            activity = try Activity.request(attributes: SetaLiveAttributes(dest: dest), content: content, pushType: nil)
            return ""
        } catch { return error.localizedDescription }
    }

    func end() async {
        for a in Activity<SetaLiveAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
        activity = nil
    }
}

// MARK: - Registro das viagens

/// Conteúdo BOALI · Boali & co — grava o registro de cada viagem como arquivo de texto em Documents/registros.
/// Assim ele aparece no app Arquivos (No iPhone › Seta a Seta) e pode ser copiado pelo Mac com
/// `xcrun devicectl device copy from --domain-type appDataContainer`. A página monta o texto; aqui só entra e sai arquivo.
@objc(TripLogPlugin)
public class TripLogPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TripLogPlugin"
    public let jsName = "TripLog"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise)
    ]
    private let work = DispatchQueue(label: "registro.viagens")

    private func folder() throws -> URL {
        let docs = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let dir = docs.appendingPathComponent("registros", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: nil)
        return dir
    }

    /// Só nomes simples (letras, números, _ . -), para nunca sair da pasta dos registros.
    private func file(_ name: String) throws -> URL {
        let ok = !name.isEmpty && !name.hasPrefix(".") && name.range(of: "^[A-Za-z0-9_.-]+$", options: .regularExpression) != nil
        guard ok else { throw NSError(domain: "TripLog", code: 1, userInfo: [NSLocalizedDescriptionKey: "Nome de arquivo inválido"]) }
        return try folder().appendingPathComponent(name)
    }

    @objc func write(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? "", text = call.getString("text") ?? ""
        work.async {
            do {
                let url = try self.file(name)
                try text.write(to: url, atomically: true, encoding: .utf8)
                call.resolve(["path": url.path])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? ""
        work.async {
            do {
                let url = try self.file(name)
                if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
                call.resolve([:])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        work.async {
            do {
                let names = try FileManager.default.contentsOfDirectory(atPath: try self.folder().path).filter { !$0.hasPrefix(".") }.sorted()
                call.resolve(["names": names])
            } catch { call.reject(error.localizedDescription) }
        }
    }
}

// MARK: - Mapa

/// WKWebView do app: o mapa fica atrás da página e, fora dos cartões (retângulos que a página informa),
/// o toque passa direto para o mapa, para arrastar, girar e tocar nos radares.
class PassWebView: WKWebView {
    weak var passMap: UIView?
    var passBlock = true          // true: a página fica com todos os toques (menu ou tela aberta)
    var passRects: [CGRect] = []  // cartões da página por cima do mapa

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if let m = passMap, !m.isHidden, !passBlock, !passRects.contains(where: { $0.contains(point) }) {
            return m.hitTest(convert(point, to: m), with: event) ?? m
        }
        return super.hitTest(point, with: event)
    }
}

/// Mapa do Apple Maps em tela cheia, atrás da página (a página fica transparente e desenha os cartões por cima).
/// Mostra a rota em azul, o destino, os radares, as trocas de limite e a posição, com o mapa girando no rumo da moto.
/// Quando a pessoa arrasta o mapa, ele para de seguir a posição até a página pedir `follow` de novo.
@objc(MapPlugin)
public class MapPlugin: CAPPlugin, CAPBridgedPlugin, MKMapViewDelegate, UIGestureRecognizerDelegate {
    public let identifier = "MapPlugin"
    public let jsName = "MapView"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "layout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPosition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRadars", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLimits", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setExtras", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "follow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "overview", returnType: CAPPluginReturnPromise)
    ]
    private var radars: [RadarPin] = []
    private var limits: [LimitPin] = []
    private var extras: [ExtraPin] = []
    private var map: MKMapView?
    private let me = MKPointAnnotation()
    private var meAdded = false
    private weak var meView: MKAnnotationView?
    private var dest: MKPointAnnotation?
    private var line: MKPolyline?
    private var following = true
    private var touching = 0
    private var holds = 0
    private var holding: Bool { holds > 0 }
    private var hasPos = false
    private var heading = 0.0
    private var speed = 0.0
    private var puck = false
    private var link: CADisplayLink?
    private var camFrom: MKMapCamera?
    private var camTo: MKMapCamera?
    private var camT0 = 0.0
    private var camDur = 0.0
    private var camEase = false
    private var lastFix = 0.0

    @objc func show(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let wv = self.bridge?.webView else { call.reject("sem tela"); return }
            let m: MKMapView
            if let cur = self.map { m = cur } else {
                m = MKMapView(frame: wv.bounds)
                m.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                m.delegate = self
                m.overrideUserInterfaceStyle = .dark
                m.showsCompass = false
                m.showsTraffic = true
                m.insetsLayoutMarginsFromSafeArea = false
                let gs: [UIGestureRecognizer] = [
                    UIPanGestureRecognizer(target: self, action: #selector(self.userGesture(_:))),
                    UIPinchGestureRecognizer(target: self, action: #selector(self.userGesture(_:))),
                    UIRotationGestureRecognizer(target: self, action: #selector(self.userGesture(_:)))
                ]
                for g in gs { g.delegate = self; g.cancelsTouchesInView = false; m.addGestureRecognizer(g) }
                // dedo encostou no mapa: a câmera para de seguir na hora (o arrastar só é reconhecido uns pontos depois)
                for n in 1...2 { // um dedo, ou dois encostando juntos (pinça)
                    let down = UILongPressGestureRecognizer(target: self, action: #selector(self.touchDown(_:)))
                    down.minimumPressDuration = 0
                    down.allowableMovement = .greatestFiniteMagnitude
                    down.numberOfTouchesRequired = n
                    down.delegate = self
                    down.cancelsTouchesInView = false
                    m.addGestureRecognizer(down)
                }
                // a página fica transparente para o mapa aparecer por trás dela
                wv.isOpaque = false
                wv.scrollView.isOpaque = false
                wv.scrollView.backgroundColor = .clear
                // o Capacitor pinta a WebView com o backgroundColor do capacitor.config.json, e o WKWebView
                // repassa essa cor para a página como fundo opaco: sem limpar aqui, o mapa fica escondido
                wv.backgroundColor = .clear
                wv.insertSubview(m, at: 0)
                (wv as? PassWebView)?.passMap = m
                self.map = m
            }
            m.frame = wv.bounds
            m.isHidden = false
            call.resolve()
        }
    }

    @objc func hide(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.map?.isHidden = true; call.resolve() }
    }

    /// rects: [x, y, largura, altura, ...] dos cartões da página; block: a página fica com todos os toques;
    /// top/bottom: quanto os cartões cobrem em cima e embaixo, para a posição ficar no meio da parte livre.
    @objc func layout(_ call: CAPPluginCall) {
        let flat = call.getArray("rects")?.compactMap { ($0 as? NSNumber)?.doubleValue } ?? []
        let block = call.getBool("block") ?? false
        let top = CGFloat(call.getDouble("top") ?? 0), bottom = CGFloat(call.getDouble("bottom") ?? 0)
        DispatchQueue.main.async {
            var rs: [CGRect] = []
            var i = 0
            while i + 3 < flat.count { rs.append(CGRect(x: flat[i], y: flat[i + 1], width: flat[i + 2], height: flat[i + 3])); i += 4 }
            if let pv = self.bridge?.webView as? PassWebView { pv.passRects = rs; pv.passBlock = block }
            if let m = self.map {
                let mg = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
                if m.layoutMargins != mg {
                    m.layoutMargins = mg
                    if self.following && self.hasPos && !self.holding { self.glide(0.3, ease: true) }
                }
            }
            call.resolve()
        }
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
                if !self.hasPos { // sem posição ainda: mostra a rota inteira
                    m.setVisibleMapRect(l.boundingMapRect, edgePadding: UIEdgeInsets(top: 30, left: 30, bottom: 30, right: 30), animated: false)
                }
            }
            call.resolve()
        }
    }

    /// puck: false só centraliza o mapa (última posição conhecida, antes de o GPS ligar), sem desenhar o marcador.
    @objc func setPosition(_ call: CAPPluginCall) {
        guard let lat = call.getDouble("lat"), let lng = call.getDouble("lng") else { call.resolve(); return }
        let heading = call.getDouble("heading") ?? 0, speed = call.getDouble("speed") ?? 0, puck = call.getBool("puck") ?? true
        DispatchQueue.main.async {
            guard let m = self.map, !m.isHidden else { call.resolve(); return }
            self.me.coordinate = CLLocationCoordinate2D(latitude: lat, longitude: lng)
            self.heading = heading; self.speed = speed; self.puck = puck; self.hasPos = true
            if puck && !self.meAdded { m.addAnnotation(self.me); self.meAdded = true }
            // a câmera leva até a próxima leitura do GPS para chegar: movimento contínuo, sem parar entre uma leitura e outra
            let now = CACurrentMediaTime()
            let gap = self.lastFix > 0 ? min(1.2, max(0.25, now - self.lastFix)) : 0.5
            self.lastFix = now
            if self.following && self.touching == 0 && !self.holding { self.glide(gap, ease: false) }
            self.rotateMe()
            call.resolve()
        }
    }

    /// Câmera na posição: mais rápido, mais de longe; o mapa gira para o rumo ficar para cima.
    private func cameraNow() -> MKMapCamera {
        puck
            ? MKMapCamera(lookingAtCenter: me.coordinate, fromDistance: min(1800.0, 550.0 + max(0, speed) * 45.0), pitch: 40, heading: heading)
            : MKMapCamera(lookingAtCenter: me.coordinate, fromDistance: 2500, pitch: 0, heading: 0)
    }

    /// Leva a câmera até a posição quadro a quadro, sem usar a animação do MapKit: a animação do MapKit não pode ser
    /// interrompida (parar com setCamera cancela o arrastar da pessoa) e, enquanto roda, puxa o mapa de volta a cada quadro,
    /// então o arrastar tremia e não saía do lugar. Este movimento para na hora em que o dedo encosta (stopGlide).
    private func glide(_ duration: Double, ease: Bool) {
        guard let m = map, hasPos else { return }
        camFrom = m.camera.copy() as? MKMapCamera
        camTo = cameraNow()
        camT0 = CACurrentMediaTime(); camDur = duration; camEase = ease
        if link == nil {
            let l = CADisplayLink(target: self, selector: #selector(glideStep))
            l.add(to: .main, forMode: .common)
            link = l
        }
    }

    private func stopGlide() { link?.invalidate(); link = nil }

    @objc private func glideStep() {
        guard let m = map, !m.isHidden, let a = camFrom, let b = camTo, following, !holding, touching == 0 else { stopGlide(); return }
        var t = min(1, max(0, (CACurrentMediaTime() - camT0) / camDur))
        let done = t >= 1
        if camEase { t = t * t * (3 - 2 * t) }
        let turn = (b.heading - a.heading + 540).truncatingRemainder(dividingBy: 360) - 180 // gira pelo lado mais curto
        let ac = a.centerCoordinate, bc = b.centerCoordinate
        m.camera = MKMapCamera(
            lookingAtCenter: CLLocationCoordinate2D(latitude: ac.latitude + (bc.latitude - ac.latitude) * t, longitude: ac.longitude + (bc.longitude - ac.longitude) * t),
            fromDistance: a.centerCoordinateDistance + (b.centerCoordinateDistance - a.centerCoordinateDistance) * t,
            pitch: a.pitch + (b.pitch - a.pitch) * CGFloat(t),
            heading: (a.heading + turn * t + 360).truncatingRemainder(dividingBy: 360))
        if done { stopGlide() }
    }

    /// A seta da posição aponta para o rumo mesmo com o mapa solto (girado de outro jeito).
    private func rotateMe() {
        guard let m = map, let v = meView else { return }
        v.transform = CGAffineTransform(rotationAngle: CGFloat((heading - m.camera.heading) * .pi / 180))
    }

    /// Volta a seguir a posição.
    @objc func follow(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.following = true
            if let m = self.map {
                for a in m.selectedAnnotations { m.deselectAnnotation(a, animated: false) }
                self.glide(0.45, ease: true) // volta curta e contínua; as leituras seguintes do GPS continuam do ponto em que ela estiver
            }
            call.resolve()
        }
    }

    /// Mostra a rota inteira; o mapa fica solto até a página pedir `follow`.
    @objc func overview(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let m = self.map, let l = self.line {
                self.following = false
                m.setVisibleMapRect(l.boundingMapRect, edgePadding: UIEdgeInsets(top: 40, left: 40, bottom: 40, right: 40), animated: true)
            }
            call.resolve()
        }
    }

    /// Com o dedo no mapa, nenhuma leitura do GPS mexe na câmera, e o movimento de seguir que estiver em curso para na hora:
    /// sem isso ele brigava com o arrastar e o mapa tremia sem sair do lugar.
    @objc private func touchDown(_ g: UIGestureRecognizer) {
        switch g.state {
        case .began:
            holds += 1
            stopGlide()
        case .ended, .cancelled:
            holds = max(0, holds - 1)
        default: break
        }
    }

    @objc private func userGesture(_ g: UIGestureRecognizer) {
        switch g.state {
        case .began:
            touching += 1
            following = false
            notifyListeners("user", data: ["phase": "start"])
        case .ended, .cancelled, .failed:
            touching = max(0, touching - 1)
            if touching == 0 { notifyListeners("user", data: ["phase": "end"]) }
        default: break
        }
    }

    public func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    public func mapViewDidChangeVisibleRegion(_ mapView: MKMapView) { rotateMe() }

    /// Com o mapa solto, avisa a página de onde ele parou, para ela mandar os radares daquela região.
    public func mapView(_ mapView: MKMapView, regionDidChangeAnimated animated: Bool) {
        rotateMe()
        guard !following else { return }
        let r = mapView.region
        notifyListeners("region", data: ["lat": r.center.latitude, "lng": r.center.longitude,
                                         "radius": max(r.span.latitudeDelta, r.span.longitudeDelta) * 111_320 / 2])
    }

    /// Tocar num radar ou numa placa abre o balão com os detalhes e solta o mapa, para dar tempo de ler.
    public func mapView(_ mapView: MKMapView, didSelect view: MKAnnotationView) {
        guard let a = view.annotation as? MKPointAnnotation, a is RadarPin || a is LimitPin || a is ExtraPin else { return }
        if meAdded {
            let d = CLLocation(latitude: a.coordinate.latitude, longitude: a.coordinate.longitude)
                .distance(from: CLLocation(latitude: me.coordinate.latitude, longitude: me.coordinate.longitude))
            a.subtitle = d >= 1000 ? String(format: "a %.1f km de você", d / 1000).replacingOccurrences(of: ".", with: ",")
                                   : "a \(Int((d / 10).rounded()) * 10) m de você"
        }
        following = false
        notifyListeners("user", data: ["phase": "end"])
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

    /// radars: [{ lat, lng, kind (0 fixo, 1 trecho, 2 semáforo, 3 fixo marcado pela pessoa, 4 móvel marcado pela pessoa), lim }] — a lista completa dos radares a mostrar.
    /// Só tira os que saíram e põe os novos: quem continua fica como está, para o balão aberto num radar não sumir a cada atualização.
    @objc func setRadars(_ call: CAPPluginCall) {
        let list = call.getArray("radars")?.compactMap { $0 as? [String: Any] } ?? []
        DispatchQueue.main.async {
            guard let m = self.map else { call.resolve(); return }
            var old: [String: RadarPin] = [:]
            for p in self.radars { old[p.key] = p }
            var seen = Set<String>(), keep: [RadarPin] = [], add: [RadarPin] = []
            for r in list {
                guard let la = (r["lat"] as? NSNumber)?.doubleValue, let lo = (r["lng"] as? NSNumber)?.doubleValue else { continue }
                let kind = (r["kind"] as? NSNumber)?.intValue ?? 0, lim = (r["lim"] as? NSNumber)?.intValue ?? 0
                let key = "\(la),\(lo),\(kind),\(lim)"
                if seen.contains(key) { continue }
                seen.insert(key)
                if let p = old[key] { keep.append(p); continue }
                let p = RadarPin()
                p.key = key
                p.coordinate = CLLocationCoordinate2D(latitude: la, longitude: lo)
                p.kind = kind
                p.lim = lim
                p.title = (kind == 1 ? "Radar de trecho" : kind == 2 ? "Radar de semáforo" : kind == 3 ? "Radar marcado por você" : kind == 4 ? "Radar móvel marcado por você" : "Radar") + (lim > 0 ? " · \(lim) km/h" : " · limite não informado")
                add.append(p)
            }
            m.removeAnnotations(self.radars.filter { !seen.contains($0.key) })
            m.addAnnotations(add)
            self.radars = keep + add
            call.resolve()
        }
    }

    /// limits: [{ lat, lng, lim }] — placas nos pontos da rota em que o limite da via muda.
    @objc func setLimits(_ call: CAPPluginCall) {
        let list = call.getArray("limits")?.compactMap { $0 as? [String: Any] } ?? []
        DispatchQueue.main.async {
            guard let m = self.map else { call.resolve(); return }
            var old: [String: LimitPin] = [:]
            for p in self.limits { old[p.key] = p }
            var seen = Set<String>(), keep: [LimitPin] = [], add: [LimitPin] = []
            for r in list {
                guard let la = (r["lat"] as? NSNumber)?.doubleValue, let lo = (r["lng"] as? NSNumber)?.doubleValue else { continue }
                let lim = (r["lim"] as? NSNumber)?.intValue ?? 0
                let key = "\(la),\(lo),\(lim)"
                if seen.contains(key) { continue }
                seen.insert(key)
                if let p = old[key] { keep.append(p); continue }
                let p = LimitPin()
                p.key = key
                p.coordinate = CLLocationCoordinate2D(latitude: la, longitude: lo)
                p.lim = lim
                p.title = "Limite passa a \(lim) km/h"
                add.append(p)
            }
            m.removeAnnotations(self.limits.filter { !seen.contains($0.key) })
            m.addAnnotations(add)
            self.limits = keep + add
            call.resolve()
        }
    }

    /// points: [{ lat, lng, k ("b" lombada, "t" praça de pedágio, "f" pedágio sem cancela), name }] — lombadas e pedágios, só para olhar no mapa.
    @objc func setExtras(_ call: CAPPluginCall) {
        let list = call.getArray("points")?.compactMap { $0 as? [String: Any] } ?? []
        DispatchQueue.main.async {
            guard let m = self.map else { call.resolve(); return }
            var old: [String: ExtraPin] = [:]
            for p in self.extras { old[p.key] = p }
            var seen = Set<String>(), keep: [ExtraPin] = [], add: [ExtraPin] = []
            for r in list {
                guard let la = (r["lat"] as? NSNumber)?.doubleValue, let lo = (r["lng"] as? NSNumber)?.doubleValue else { continue }
                let k = r["k"] as? String ?? "b", name = r["name"] as? String ?? ""
                let key = "\(la),\(lo),\(k)"
                if seen.contains(key) { continue }
                seen.insert(key)
                if let p = old[key] { keep.append(p); continue }
                let p = ExtraPin()
                p.key = key
                p.coordinate = CLLocationCoordinate2D(latitude: la, longitude: lo)
                p.k = k
                p.title = k == "b" ? "Lombada" : (k == "f" ? "Pedágio sem cancela (paga depois)" : "Pedágio") + (name.isEmpty ? "" : " · \(name)")
                add.append(p)
            }
            m.removeAnnotations(self.extras.filter { !seen.contains($0.key) })
            m.addAnnotations(add)
            self.extras = keep + add
            call.resolve()
        }
    }

    /// Lombada: disco cinza pequeno com um arco. Pedágio: disco verde com "R$" (aro laranja no pórtico sem cancela).
    private static func extraImage(_ k: String) -> UIImage {
        let bump = k == "b", s: CGFloat = bump ? 20 : 28
        return UIGraphicsImageRenderer(size: CGSize(width: s, height: s)).image { _ in
            let p = UIBezierPath(ovalIn: CGRect(x: 2, y: 2, width: s - 4, height: s - 4))
            (bump ? UIColor.systemGray : UIColor.systemGreen).setFill()
            (k == "f" ? UIColor.systemOrange : UIColor.white).setStroke()
            p.lineWidth = k == "f" ? 3 : 1.5
            p.fill()
            p.stroke()
            if bump {
                let arc = UIBezierPath(arcCenter: CGPoint(x: s / 2, y: s / 2 + 3), radius: 5, startAngle: .pi, endAngle: 0, clockwise: true)
                UIColor.white.setStroke()
                arc.lineWidth = 2
                arc.stroke()
            } else {
                let t = "R$" as NSString
                let at: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 10, weight: .bold), .foregroundColor: UIColor.white]
                let sz = t.size(withAttributes: at)
                t.draw(at: CGPoint(x: (s - sz.width) / 2, y: (s - sz.height) / 2), withAttributes: at)
            }
        }
    }

    /// Placa redonda pequena (fundo branco, aro vermelho) com o limite dentro.
    private static func signImage(_ lim: Int) -> UIImage {
        let s: CGFloat = 26
        return UIGraphicsImageRenderer(size: CGSize(width: s, height: s)).image { _ in
            let p = UIBezierPath(ovalIn: CGRect(x: 2, y: 2, width: s - 4, height: s - 4))
            UIColor(white: 0.96, alpha: 1).setFill()
            UIColor(red: 0.84, green: 0.15, blue: 0.12, alpha: 1).setStroke()
            p.lineWidth = 3.5
            p.fill()
            p.stroke()
            let t = String(lim) as NSString
            let at: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: lim >= 100 ? 9 : 11, weight: .bold), .foregroundColor: UIColor.black]
            let sz = t.size(withAttributes: at)
            t.draw(at: CGPoint(x: (s - sz.width) / 2, y: (s - sz.height) / 2), withAttributes: at)
        }
    }

    /// Marcador de radar: disco colorido (vermelho fixo, laranja trecho, roxo semáforo) com aro branco e o limite dentro.
    /// É uma imagem simples, como a placa de limite: não muda de tamanho ao tocar e abre o mesmo balão.
    private static func radarImage(_ kind: Int, _ lim: Int) -> UIImage {
        let s: CGFloat = 32
        let color = kind == 1 ? UIColor.systemOrange : kind == 2 ? UIColor.systemPurple : kind == 3 ? UIColor.systemTeal : kind == 4 ? UIColor.systemBrown : UIColor.systemRed
        return UIGraphicsImageRenderer(size: CGSize(width: s, height: s)).image { _ in
            let p = UIBezierPath(ovalIn: CGRect(x: 2, y: 2, width: s - 4, height: s - 4))
            color.setFill()
            UIColor.white.setStroke()
            p.lineWidth = 2
            p.fill()
            p.stroke()
            let t = (lim > 0 ? String(lim) : "!") as NSString
            let at: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: lim >= 100 ? 11 : 13, weight: .bold), .foregroundColor: UIColor.white]
            let sz = t.size(withAttributes: at)
            t.draw(at: CGPoint(x: (s - sz.width) / 2, y: (s - sz.height) / 2), withAttributes: at)
        }
    }

    public func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
        if let r = annotation as? RadarPin {
            let id = "radar\(r.kind)-\(r.lim)"
            let v = mapView.dequeueReusableAnnotationView(withIdentifier: id) ?? MKAnnotationView(annotation: r, reuseIdentifier: id)
            v.annotation = r
            v.image = MapPlugin.radarImage(r.kind, r.lim)
            v.canShowCallout = true
            v.displayPriority = .defaultHigh
            return v
        }
        if let l = annotation as? LimitPin {
            let id = "lim\(l.lim)"
            let v = mapView.dequeueReusableAnnotationView(withIdentifier: id) ?? MKAnnotationView(annotation: l, reuseIdentifier: id)
            v.annotation = l
            v.image = MapPlugin.signImage(l.lim)
            v.canShowCallout = true
            v.displayPriority = .defaultLow
            return v
        }
        if let e = annotation as? ExtraPin {
            let id = "extra-\(e.k)"
            let v = mapView.dequeueReusableAnnotationView(withIdentifier: id) ?? MKAnnotationView(annotation: e, reuseIdentifier: id)
            v.annotation = e
            v.image = MapPlugin.extraImage(e.k)
            v.canShowCallout = true
            v.displayPriority = e.k == "b" ? .defaultLow : .defaultHigh
            return v
        }
        guard annotation === me else { return nil }
        let id = "me"
        let v = mapView.dequeueReusableAnnotationView(withIdentifier: id) ?? MKAnnotationView(annotation: annotation, reuseIdentifier: id)
        v.annotation = annotation
        let cfg = UIImage.SymbolConfiguration(pointSize: 30, weight: .bold)
        v.image = UIImage(systemName: "location.north.circle.fill", withConfiguration: cfg)?.withTintColor(.systemBlue, renderingMode: .alwaysOriginal)
        v.displayPriority = .required
        meView = v
        rotateMe()
        return v
    }
}

/// Marcador de radar no mapa: vermelho (fixo), laranja (trecho) ou roxo (semáforo), com o limite dentro.
class RadarPin: MKPointAnnotation {
    var key = ""
    var kind = 0
    var lim = 0
}

/// Placa de troca de limite ao longo da rota.
class LimitPin: MKPointAnnotation {
    var key = ""
    var lim = 0
}

/// Lombada ou pedágio no mapa (só para olhar; não gera aviso).
class ExtraPin: MKPointAnnotation {
    var key = ""
    var k = "b"
}
