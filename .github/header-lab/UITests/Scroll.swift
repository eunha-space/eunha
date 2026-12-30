import XCTest

final class Scroll: XCTestCase {
    func say(_ word: String) {
        var r = URLRequest(url: URL(string: "http://localhost:8099/say")!)
        r.httpMethod = "POST"
        r.httpBody = word.data(using: .utf8)
        let done = expectation(description: word)
        URLSession.shared.dataTask(with: r) { _, _, _ in done.fulfill() }.resume()
        wait(for: [done], timeout: 10)
    }
    func drag(_ app: XCUIApplication, _ from: CGFloat, _ to: CGFloat, _ v: CGFloat, dx: CGFloat = 0, hold: Double = 0) {
        let a = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from))
        let b = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5 + dx, dy: to))
        a.press(forDuration: 0.02, thenDragTo: b, withVelocity: XCUIGestureVelocity(v), thenHoldForDuration: hold)
    }
    func scroll(_ app: XCUIApplication) {
        sleep(6)
        say("flings down")
        for _ in 0..<6 { drag(app, 0.75, 0.25, 2500) }
        sleep(1)
        say("flings up")
        for _ in 0..<3 { drag(app, 0.3, 0.8, 2500) }
        sleep(1)
        say("back and forth")
        for _ in 0..<4 { drag(app, 0.75, 0.35, 1500); drag(app, 0.35, 0.75, 1500) }
        sleep(1)
        say("slow")
        for _ in 0..<3 { drag(app, 0.75, 0.3, 300, hold: 0.4); drag(app, 0.3, 0.6, 300, hold: 0.4) }
        say("aslant")
        for _ in 0..<3 { drag(app, 0.75, 0.3, 1200, dx: 0.2); drag(app, 0.3, 0.7, 1200, dx: -0.2) }
        sleep(1)
        say("to the top")
        for _ in 0..<12 { drag(app, 0.3, 0.85, 4000) }
        sleep(1)
        say("bounce")
        for _ in 0..<2 { drag(app, 0.35, 0.8, 800); sleep(1) }
        say("end")
    }
    override func setUp() {
        continueAfterFailure = true
        // A page is never idle, and each gesture would wait a minute for it.
        guard let process = NSClassFromString("XCUIApplicationProcess") else { return say("no process class") }
        let one: @convention(block) (AnyObject, Bool) -> Void = { _, _ in }
        let two: @convention(block) (AnyObject, Bool, Bool) -> Void = { _, _, _ in }
        for (name, block) in [("waitForQuiescenceIncludingAnimationsIdle:", one as Any), ("waitForQuiescenceIncludingAnimationsIdle:isPreEvent:", two as Any)] {
            guard let method = class_getInstanceMethod(process, NSSelectorFromString(name)) else { continue }
            method_setImplementation(method, imp_implementationWithBlock(block))
            say("no waiting: \(name)")
        }
    }
    func testHost() {
        let app = XCUIApplication()
        app.launch()
        scroll(app)
    }
    func testSafari() {
        let app = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        app.activate()
        scroll(app)
    }
}
