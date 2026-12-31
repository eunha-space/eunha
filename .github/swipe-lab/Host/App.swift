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
            // "native": only what UIKit does by itself.
            if kind != "native" {
                theView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: location.origin + '/' }))", completionHandler: nil)
            } else { theView?.evaluateJavaScript("window.dispatchEvent(new Event('lab:tap'))", completionHandler: nil) }
            return kind != "refused"
        }
    }
}
