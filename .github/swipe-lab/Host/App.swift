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
weak var theView: WKWebView?
// Where the web view itself has the page, each frame after a tap.
final class Watch: NSObject {
    static let shared = Watch()
    var rows: [String] = [], from = 0.0, was = "", link: CADisplayLink?
    func tap() {
        if link == nil { link = CADisplayLink(target: self, selector: #selector(look)); link?.add(to: .main, forMode: .common) }
        from = CACurrentMediaTime(); was = ""
        rows.append("\(Int(Date().timeIntervalSince1970 * 1000)) UITAP")
    }
    @objc func look() {
        guard from > 0, let s = theView?.scrollView else { return }
        let t = CACurrentMediaTime() - from
        let now = "\(Int(s.contentOffset.y.rounded())) \(Int(s.contentSize.height))"
        if t < 3.5 { if now != was { was = now; rows.append("\(Int(Date().timeIntervalSince1970 * 1000)) ui \(Int(t * 1000)) \(now)") } }
        else if !rows.isEmpty {
            var r = URLRequest(url: URL(string: "http://localhost:8099/ui")!); r.httpMethod = "POST"; r.httpBody = rows.joined(separator: "\n").data(using: .utf8)
            rows = []; from = 0
            URLSession.shared.dataTask(with: r).resume()
        }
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
        theView = view
        view.load(URLRequest(url: URL(string: "http://localhost:8099/")!))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
@main struct Lab: App {
    var body: some Scene {
        WindowGroup {
            Page().ignoresSafeArea(.container, edges: .bottom)
                .overlay(alignment: .bottom) { if ProcessInfo.processInfo.environment["BAR"] == nil { Color.gray.frame(height: 84).ignoresSafeArea() } else { Bar().frame(height: 83).ignoresSafeArea(.all, edges: .bottom) } }
        }
    }
}

// SocialTabBar of naru-pub/apple.
struct Bar: UIViewControllerRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIViewController(context: Context) -> UITabBarController {
        let controller = UITabBarController()
        controller.traitOverrides.horizontalSizeClass = .compact
        controller.delegate = context.coordinator
        controller.view.backgroundColor = .clear
        controller.viewControllers = [("home", "house"), ("explore", "magnifyingglass"), ("alerts", "bell"), ("messages", "envelope"), ("naru", "sailboat")].map { title, symbol in
            let empty = UIViewController()
            empty.view.backgroundColor = .clear
            empty.tabBarItem = UITabBarItem(title: title, image: UIImage(systemName: symbol), selectedImage: nil)
            return empty
        }
        return controller
    }
    func updateUIViewController(_ controller: UITabBarController, context: Context) {}
    final class Coordinator: NSObject, UITabBarControllerDelegate {
        func tabBarController(_ controller: UITabBarController, shouldSelect tab: UIViewController) -> Bool {
            let kind = ProcessInfo.processInfo.environment["BAR"]
            Watch.shared.tap()
            // "native": only what UIKit does by itself.
            if kind != "native" {
                theView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: location.origin + '/' }))", completionHandler: nil)
            } else { theView?.evaluateJavaScript("window.dispatchEvent(new Event('lab:tap'))", completionHandler: nil) }
            return kind != "refused"
        }
    }
}
