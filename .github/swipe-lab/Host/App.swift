import SwiftUI
import WebKit

// As naru-pub/apple shows 나루 소셜 (SocialView, SocialWeb): the page from under
// the status bar to the foot of the screen, with a bar over that.
final class PageView: WKWebView {
    override var safeAreaInsets: UIEdgeInsets {
        var insets = super.safeAreaInsets
        insets.bottom += 50
        return insets
    }
}
struct Page: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.allowsInlineMediaPlayback = true
        let kind = ProcessInfo.processInfo.environment["LAB"] ?? "host"
        if kind == "host" { c.userContentController.addUserScript(WKUserScript(source: """
        Object.defineProperty(navigator, 'standalone', { get: () => true })
        window.eunhaHost = { managesAccounts: true, drawsNavigation: true, drawsSidebar: true, sidebarOpen: false, leavesBackSwipe: true, onState: () => {}, accounts: [] }
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true)) }
        let view = PageView(frame: .zero, configuration: c)
        view.allowsBackForwardNavigationGestures = true
        view.load(URLRequest(url: URL(string: "http://localhost:8099/")!))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
@main struct Lab: App {
    var body: some Scene {
        WindowGroup {
            Page().ignoresSafeArea(.container, edges: .bottom)
                .overlay(alignment: .bottom) { Color.gray.frame(height: 84).ignoresSafeArea() }
        }
    }
}
