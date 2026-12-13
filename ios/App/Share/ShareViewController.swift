// Conteúdo BOALI · Boali & co — Seta a Seta
import UIKit
import MapKit
import UniformTypeIdentifiers

/// "Compartilhar → Seta a Seta": junta o que o outro app mandou (link, texto, cartão de endereço ou local do Mapas)
/// e abre o app com setaaseta://ir?…, que entende o destino e traça a rota (InboxPlugin + core.js › sharedPlace).
/// Não guarda nem envia nada: só repassa para o app.
class ShareViewController: UIViewController {
    private let label = UILabel()
    private var started = false
    private var text = "", link = "", name = "", address = "", coord = ""

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.black.withAlphaComponent(0.35)
        let card = UIView()
        card.backgroundColor = UIColor(red: 0.08, green: 0.08, blue: 0.08, alpha: 1)
        card.layer.cornerRadius = 18
        card.translatesAutoresizingMaskIntoConstraints = false
        label.text = "Enviando para o Seta a Seta…"
        label.textColor = .white
        label.font = .systemFont(ofSize: 16, weight: .semibold)
        label.numberOfLines = 0
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(label)
        view.addSubview(card)
        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            card.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -48),
            label.topAnchor.constraint(equalTo: card.topAnchor, constant: 20),
            label.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -20),
            label.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 24),
            label.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -24)
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if started { return }
        started = true
        collect()
    }

    private func collect() {
        let group = DispatchGroup()
        for item in (extensionContext?.inputItems as? [NSExtensionItem]) ?? [] {
            if let t = item.attributedContentText?.string, !t.isEmpty { add(text: t) }
            for p in item.attachments ?? [] {
                if p.canLoadObject(ofClass: MKMapItem.self) {
                    group.enter()
                    _ = p.loadObject(ofClass: MKMapItem.self) { obj, _ in
                        DispatchQueue.main.async {
                            if let m = obj as? MKMapItem {
                                let c = m.placemark.coordinate
                                if CLLocationCoordinate2DIsValid(c), c.latitude != 0 || c.longitude != 0 {
                                    self.coord = String(format: "%.6f,%.6f", locale: Locale(identifier: "en_US_POSIX"), c.latitude, c.longitude)
                                }
                                if let n = m.name, !n.isEmpty { self.name = n }
                            }
                            group.leave()
                        }
                    }
                }
                if p.hasItemConformingToTypeIdentifier(UTType.vCard.identifier) {
                    group.enter()
                    _ = p.loadDataRepresentation(forTypeIdentifier: UTType.vCard.identifier) { data, _ in
                        DispatchQueue.main.async {
                            if let d = data, let s = String(data: d, encoding: .utf8) { self.readCard(s) }
                            group.leave()
                        }
                    }
                }
                if p.hasItemConformingToTypeIdentifier(UTType.url.identifier) && !p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                    group.enter()
                    p.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                        let s = (item as? URL)?.absoluteString ?? (item as? String) ?? ""
                        DispatchQueue.main.async {
                            if self.link.isEmpty, !s.isEmpty, !s.hasPrefix("file:") { self.link = s }
                            group.leave()
                        }
                    }
                }
                if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    group.enter()
                    p.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                        var s = ""
                        if let v = item as? String { s = v }
                        else if let v = item as? NSAttributedString { s = v.string }
                        else if let v = item as? Data { s = String(data: v, encoding: .utf8) ?? "" }
                        DispatchQueue.main.async {
                            self.add(text: s)
                            group.leave()
                        }
                    }
                }
            }
        }
        group.notify(queue: .main) { self.send() }
    }

    private func add(text t: String) {
        let s = t.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty || text.contains(s) { return }
        text = text.isEmpty ? s : text + "\n" + s
    }

    /// Cartão (vCard) que o Mapas manda junto: aproveita o nome e o endereço.
    private func readCard(_ card: String) {
        for raw in card.components(separatedBy: .newlines) {
            guard let i = raw.firstIndex(of: ":") else { continue }
            let key = raw[..<i].uppercased(), val = String(raw[raw.index(after: i)...])
            let clean: (String) -> String = {
                $0.replacingOccurrences(of: "\\n", with: ", ").replacingOccurrences(of: "\\N", with: ", ")
                    .replacingOccurrences(of: "\\,", with: ",").replacingOccurrences(of: "\\;", with: ";")
                    .trimmingCharacters(in: .whitespaces)
            }
            if key == "FN" || key.hasPrefix("FN;") {
                if name.isEmpty { name = clean(val) }
            } else if key == "ADR" || key.hasPrefix("ADR;") || key.hasSuffix(".ADR") || key.contains(".ADR;") {
                if address.isEmpty {
                    let parts = val.replacingOccurrences(of: "\\;", with: "\u{1}").components(separatedBy: ";")
                        .map { clean($0.replacingOccurrences(of: "\u{1}", with: "\\;")) }.filter { !$0.isEmpty }
                    address = parts.joined(separator: ", ")
                }
            }
        }
    }

    private func send() {
        var comp = URLComponents()
        comp.scheme = "setaaseta"
        comp.host = "ir"
        var q: [URLQueryItem] = []
        if !coord.isEmpty { q.append(URLQueryItem(name: "ll", value: coord)) }
        if !link.isEmpty { q.append(URLQueryItem(name: "url", value: String(link.prefix(2000)))) }
        if !name.isEmpty { q.append(URLQueryItem(name: "name", value: String(name.prefix(200)))) }
        if !address.isEmpty { q.append(URLQueryItem(name: "address", value: String(address.prefix(300)))) }
        if !text.isEmpty { q.append(URLQueryItem(name: "text", value: String(text.prefix(1500)))) }
        comp.queryItems = q
        guard !q.isEmpty, let url = comp.url else {
            finish("Não achei um endereço para enviar.", after: 1.8); return
        }
        if openApp(url) { finish(nil, after: 0.6); return }
        // Se o iOS não deixar abrir o app daqui, o endereço vai copiado: o app oferece a rota ao abrir.
        UIPasteboard.general.string = !link.isEmpty ? link : !address.isEmpty ? address : text
        finish("Endereço copiado. Abra o Seta a Seta para ir até lá.", after: 2.2)
    }

    /// Uma extensão não tem UIApplication.shared; o aplicativo é alcançado pela cadeia de respostas da tela.
    /// O Xcode exige APPLICATION_EXTENSION_API_ONLY = YES, que esconde open(_:options:completionHandler:);
    /// por isso a chamada vai pelo seletor (protocolo AppOpener).
    private func openApp(_ url: URL) -> Bool {
        var r: UIResponder? = self
        while let cur = r {
            if cur is UIApplication, cur.responds(to: #selector(AppOpener.open(_:options:completionHandler:))) {
                unsafeBitCast(cur, to: AppOpener.self).open(url, options: [:], completionHandler: nil)
                return true
            }
            r = cur.next
        }
        return false
    }

    private func finish(_ message: String?, after: TimeInterval) {
        if let m = message { label.text = m }
        DispatchQueue.main.asyncAfter(deadline: .now() + after) {
            self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        }
    }
}

@objc private protocol AppOpener {
    @objc(openURL:options:completionHandler:)
    func open(_ url: URL, options: [String: Any], completionHandler: ((Bool) -> Void)?)
}
