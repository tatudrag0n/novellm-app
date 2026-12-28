import SwiftUI
import WebKit

// Novellm iOS版 最小シェル（WKWebView）
// UI本体はAndroid版と共通の単一HTML/JS（index.html）。
// Android版と同じ NovellmNative ブリッジを提供する。
// 注意: iOSでは実行ファイルの同梱・ダウンロード実行ができないため、
// OpenCode無料モデルは使えない（BYOKのみ）。
struct ContentView: View {
    var body: some View {
        WebView()
            .ignoresSafeArea()
    }
}

struct WebView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // localStorageを端末内に永続化
        config.userContentController.add(context.coordinator, name: "novellm")
        // Android版と同じ window.NovellmNative を生やす
        let shim = """
        window.NovellmNative = {
          http(id, method, url, headersJson, body) {
            window.webkit.messageHandlers.novellm.postMessage(
              {type: "http", id, method, url, headersJson, body});
          },
          ocStatus(id) { window.__ocCb(id, false,
            "iOSではOpenCode無料モデルは使えません。BYOKでAPIキーを登録してください。"); },
          ocSetup(id) { window.__ocCb(id, false,
            "iOSではOpenCode無料モデルは使えません。BYOKでAPIキーを登録してください。"); },
          ocStart(id) { window.__ocCb(id, false,
            "iOSではOpenCode無料モデルは使えません。BYOKでAPIキーを登録してください。"); },
          ocStop() {},
          shareText(title, text) {
            window.webkit.messageHandlers.novellm.postMessage({type: "share", title, text});
          },
          saveFile(fileName, text) {
            window.webkit.messageHandlers.novellm.postMessage({type: "save", fileName, text});
          }
        };
        """
        config.userContentController.addUserScript(
            WKUserScript(source: shim, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let webView = WKWebView(frame: .zero, configuration: config)
        context.coordinator.webView = webView
        if let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "editor") {
            // 旧UI（../index.html）への往復のため、読み取り許可はバンドル直下まで広げる
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent().deletingLastPathComponent())
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler {
        weak var webView: WKWebView?

        func userContentController(_ controller: WKUserContentController,
                                   didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any],
                  let type = body["type"] as? String else { return }
            switch type {
            case "http":
                http(body)
            case "share", "save":
                share(text: body["text"] as? String ?? "")
            default:
                break
            }
        }

        private func http(_ body: [String: Any]) {
            let id = body["id"] as? String ?? ""
            guard let urlString = body["url"] as? String,
                  let url = URL(string: urlString) else {
                callback(id: id, status: 0, body: "invalid url")
                return
            }
            var request = URLRequest(url: url)
            request.httpMethod = body["method"] as? String ?? "GET"
            if let headersJson = body["headersJson"] as? String,
               let data = headersJson.data(using: .utf8),
               let headers = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
                for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
            }
            if let text = body["body"] as? String, !text.isEmpty {
                request.httpBody = text.data(using: .utf8)
            }
            URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                let text = data.flatMap { String(data: $0, encoding: .utf8) }
                    ?? error?.localizedDescription ?? ""
                DispatchQueue.main.async { self?.callback(id: id, status: status, body: text) }
            }.resume()
        }

        private func callback(id: String, status: Int, body: String) {
            let encoded = (try? JSONSerialization.data(withJSONObject: [body]))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
            // encoded は ["..."] 形式。先頭と末尾の括弧を外して文字列リテラルにする
            let literal = String(encoded.dropFirst().dropLast())
            webView?.evaluateJavaScript(
                "window.__httpCb && window.__httpCb('\(id)', \(status), \(literal))")
        }

        private func share(text: String) {
            let activity = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .first?.windows.first?.rootViewController?
                .present(activity, animated: true)
        }
    }
}
