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
    /// A finger from one height to others, each reached over so many seconds.
    func finger(_ at: Double, _ from: Double, _ to: [(Double, Double)]) -> [[NSNumber]] {
        var path: [[NSNumber]] = [[NSNumber(value: at), 200, NSNumber(value: from)]]
        var (time, y) = (at, from)
        for (end, takes) in to {
            let steps = max(1, Int(takes * 60))
            for i in 1...steps {
                path.append([NSNumber(value: time + takes * Double(i) / Double(steps)), 200, NSNumber(value: y + (end - y) * Double(i) / Double(steps))])
            }
            (time, y) = (time + takes, end)
        }
        return path
    }
    func flick(_ at: Double, up: Bool = true) -> [[NSNumber]] {
        up ? finger(at, 620, [(300, 0.13)]) : finger(at, 300, [(640, 0.13)])
    }
    func home() {
        fingers((0..<7).map { flick(Double($0) * 0.3, up: false) })
        sleep(4)
    }
    func scroll(_ app: XCUIApplication) {
        sleep(6)
        for wait in [0.02, 0.1, 0.25, 0.5, 1.0] {
            say("pull, scroll after \(wait) s")
            let end = 0.4
            let start = end + 0.01 + wait
            fingers([finger(0, 260, [(620, end)])] + (0..<4).map { flick(start + Double($0) * 0.5) } + [flick(start + 2.2, up: false), flick(start + 2.8)])
            sleep(2)
            say("home"); home()
        }
        say("pull and push back with one finger")
        fingers([finger(0, 260, [(620, 0.4), (200, 0.3)]), flick(1.0), flick(1.5)])
        sleep(2); home()
        say("pull, held, slowly back")
        fingers([finger(0, 260, [(620, 0.4), (620, 0.3), (150, 1.2)]), flick(2.2), flick(2.8)])
        sleep(2); home()
        say("pull, slow drag at once")
        fingers([finger(0, 260, [(620, 0.4)]), finger(0.5, 650, [(200, 1.5)]), finger(2.2, 650, [(200, 1.5)])])
        sleep(2); home()
        say("pull twice, then scroll")
        fingers([finger(0, 260, [(620, 0.4)]), finger(0.6, 260, [(620, 0.4)]), flick(1.1), flick(1.6), flick(2.1)])
        sleep(2)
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
        for look in ["now", "now-busy", "sticky-busy"] {
            let app = XCUIApplication()
            app.launchEnvironment["LOOK"] = look
            app.launch()
            say("LOOK \(look)")
            scroll(app)
            app.terminate()
        }
    }
    func testSafari() {
        let app = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        app.activate()
        scroll(app)
    }
}
