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
    func pull(_ app: XCUIApplication) { drag(app, 0.3, 0.75, 900) }
    func scroll(_ app: XCUIApplication) {
        sleep(6)
        say("pull, then scroll at once")
        pull(app)
        for _ in 0..<3 { drag(app, 0.75, 0.3, 2000) }
        say("back up")
        for _ in 0..<5 { drag(app, 0.3, 0.8, 4000) }
        sleep(2)
        say("pull, wait 2 s, then scroll")
        pull(app); sleep(2)
        for _ in 0..<3 { drag(app, 0.75, 0.3, 2000) }
        say("slowly on"); drag(app, 0.75, 0.3, 300, hold: 0.3)
        say("back up")
        for _ in 0..<5 { drag(app, 0.3, 0.8, 4000) }
        sleep(2)
        say("pull, then a slow drag")
        pull(app); usleep(300_000)
        drag(app, 0.7, 0.4, 300, hold: 0.3); drag(app, 0.7, 0.4, 300, hold: 0.3)
        say("no pull: flings")
        for _ in 0..<3 { drag(app, 0.75, 0.25, 2500) }
        for _ in 0..<2 { drag(app, 0.35, 0.75, 1500) }
        say("end")
        sleep(1)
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
