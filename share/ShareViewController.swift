// Расширение «Поделиться» → Megarohas Downloader.
// Берёт ссылку страницы (Safari шарит URL) и передаёт её приложению через
// megadl://add?url=… Приложение открывается в фоне (activates = false):
// можно дальше ходить по YouTube и накидывать видео в очередь.

import AppKit
import UniformTypeIdentifiers

enum L10n {
    static let ru = Locale.preferredLanguages.first?.hasPrefix("ru") ?? false
    static let adding = ru ? "Добавляю в Megarohas Downloader…" : "Adding to Megarohas Downloader…"
    static let added = ru ? "✓ Добавлено в Megarohas Downloader" : "✓ Added to Megarohas Downloader"
    static let noLink = ru ? "На странице нет ссылки" : "No link on this page"
    static let noApp = ru ? "Megarohas Downloader не найден" : "Megarohas Downloader not found"
}

enum ShareLink {
    // URLComponents не кодирует & и = внутри значения — кодируем сами,
    // оставляя только безопасные символы RFC 3986.
    static let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    static func target(for url: URL) -> URL? {
        guard let enc = url.absoluteString.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "megadl://add?url=\(enc)")
    }

    static func webURLs(in text: String) -> [URL] {
        guard let det = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return [] }
        let range = NSRange(text.startIndex..., in: text)
        return det.matches(in: text, range: range).compactMap(\.url).filter { ["http", "https"].contains($0.scheme?.lowercased() ?? "") }
    }
}

@objc(ShareViewController)
final class ShareViewController: NSViewController {
    private var started = false
    private let label = NSTextField(labelWithString: L10n.adding)

    override func loadView() {
        let v = NSView(frame: NSRect(x: 0, y: 0, width: 340, height: 60))
        label.alignment = .center
        label.font = .systemFont(ofSize: 13, weight: .medium)
        label.frame = NSRect(x: 12, y: 20, width: 316, height: 20)
        label.autoresizingMask = [.width]
        v.addSubview(label)
        preferredContentSize = v.frame.size
        view = v
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        guard !started else { return }
        started = true
        collectURLs { [weak self] urls in
            DispatchQueue.main.async { self?.send(urls) }
        }
    }

    private func collectURLs(_ done: @escaping ([URL]) -> Void) {
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        var found: [URL] = []
        let lock = NSLock()
        let group = DispatchGroup()
        let add: (URL) -> Void = { u in
            guard ["http", "https"].contains(u.scheme?.lowercased() ?? "") else { return }
            lock.lock()
            if !found.contains(u) { found.append(u) }
            lock.unlock()
        }
        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    group.enter()
                    provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { value, _ in
                        defer { group.leave() }
                        if let u = value as? URL { add(u) }
                        else if let d = value as? Data, let u = URL(dataRepresentation: d, relativeTo: nil) { add(u) }
                        else if let s = value as? String { ShareLink.webURLs(in: s).forEach(add) }
                    }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    group.enter()
                    provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { value, _ in
                        defer { group.leave() }
                        if let s = value as? String { ShareLink.webURLs(in: s).forEach(add) }
                        else if let d = value as? Data, let s = String(data: d, encoding: .utf8) { ShareLink.webURLs(in: s).forEach(add) }
                    }
                }
            }
            if let s = item.attributedContentText?.string { ShareLink.webURLs(in: s).forEach(add) }
        }
        group.notify(queue: .main) { done(found) }
    }

    private func send(_ urls: [URL]) {
        let targets = urls.compactMap(ShareLink.target(for:))
        guard !targets.isEmpty else {
            label.stringValue = L10n.noLink
            finish(after: 1.5)
            return
        }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = false
        cfg.addsToRecentItems = false
        let group = DispatchGroup()
        var failed = false
        for t in targets {
            group.enter()
            NSWorkspace.shared.open(t, configuration: cfg) { _, error in
                if error != nil { failed = true }
                group.leave()
            }
        }
        group.notify(queue: .main) { [weak self] in
            guard let self else { return }
            self.label.stringValue = failed ? L10n.noApp : L10n.added
            self.finish(after: failed ? 2.0 : 0.8)
        }
    }

    private func finish(after seconds: Double) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
        }
    }
}
