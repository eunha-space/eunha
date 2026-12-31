// Fingers on the timelines' row, timed to the millisecond.
#import <XCTest/XCTest.h>
#import <objc/runtime.h>

@interface NSObject (Lab)
- (id)initForTouchAtPoint:(CGPoint)p offset:(double)o;
- (void)moveToPoint:(CGPoint)p atOffset:(double)o;
- (void)liftUpAtOffset:(double)o;
- (id)initWithName:(NSString *)n interfaceOrientation:(NSInteger)o;
- (void)addPointerEventPath:(id)p;
- (BOOL)synthesizeWithError:(NSError **)e;
- (void)synthesizeEvent:(id)r completion:(void (^)(BOOL, NSError *))c;
- (id)eventSynthesizer;
@end

@interface Swipe : XCTestCase
@property NSMutableArray *paths;
@property double until;
@property double Y;
@property int count;
@property double rests;
@property BOOL host;
@end

@implementation Swipe
- (void)say:(NSString *)word {
  NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"http://localhost:8099/say"]];
  r.HTTPMethod = @"POST";
  r.HTTPBody = [word dataUsingEncoding:NSUTF8StringEncoding];
  dispatch_semaphore_t s = dispatch_semaphore_create(0);
  [[NSURLSession.sharedSession dataTaskWithRequest:r completionHandler:^(NSData *d, NSURLResponse *q, NSError *e) { dispatch_semaphore_signal(s); }] resume];
  dispatch_semaphore_wait(s, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC));
}
- (void)setUp {
  self.continueAfterFailure = YES;
  Class process = NSClassFromString(@"XCUIApplicationProcess");
  for (NSString *name in @[@"waitForQuiescenceIncludingAnimationsIdle:", @"waitForQuiescenceIncludingAnimationsIdle:isPreEvent:"]) {
    Method m = class_getInstanceMethod(process, NSSelectorFromString(name));
    if (!m) continue;
    if ([name hasSuffix:@"isPreEvent:"]) method_setImplementation(m, imp_implementationWithBlock(^(id a, BOOL b, BOOL c) {}));
    else method_setImplementation(m, imp_implementationWithBlock(^(id a, BOOL b) {}));
  }
  self.Y = 480;
}
// A finger from a to b, `gap` seconds after the last one lifted (less than 0: before).
- (void)from:(CGPoint)a to:(CGPoint)b in:(double)time gap:(double)gap hold:(double)hold {
  double t = MAX(0, self.until + gap);
  id p = [[NSClassFromString(@"XCPointerEventPath") alloc] initForTouchAtPoint:a offset:t];
  // Down a while before it moves.
  double lift = t + self.rests + time + hold;
  t += self.rests;
  int n = MAX(1, (int)round(time / 0.0167));
  if (a.x != b.x || a.y != b.y) for (int i = 1; i <= n; i++) {
    double f = (double)i / n;
    [p moveToPoint:CGPointMake(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f) atOffset:t + time * f];
  }
  [p liftUpAtOffset:lift];
  [self.paths addObject:p];
  self.until = lift;
}
- (void)x:(double)a to:(double)b in:(double)time gap:(double)gap { [self from:CGPointMake(a, self.Y) to:CGPointMake(b, self.Y + 4) in:time gap:gap hold:0]; }
- (void)on:(double)gap { [self x:330 to:130 in:0.09 gap:gap]; }
- (void)back:(double)gap { [self x:70 to:270 in:0.09 gap:gap]; }
// Plays what was set down, and has the page looked at once all is at rest.
- (void)play:(NSString *)name expect:(int)place {
  id r = [[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:name interfaceOrientation:1];
  for (id p in self.paths) [r addPointerEventPath:p];
  double lasts = self.until;
  self.paths = [NSMutableArray new];
  self.until = 0;
  [self say:[NSString stringWithFormat:@"start %d %@", ++_count, name]];
  NSError *e = nil;
  if ([r respondsToSelector:@selector(synthesizeWithError:)]) {
    if (![r synthesizeWithError:&e]) [self say:[NSString stringWithFormat:@"could not: %@", e]];
  } else {
    XCTestExpectation *x = [self expectationWithDescription:@"played"];
    [[(id)XCUIDevice.sharedDevice eventSynthesizer] synthesizeEvent:r completion:^(BOOL ok, NSError *e) { [x fulfill]; }];
    [self waitForExpectations:@[x] timeout:lasts + 10];
  }
  [NSThread sleepForTimeInterval:[name containsString:@"first"] ? 0.9 : 1.5];
  [self say:[NSString stringWithFormat:@"check %d %d %@", _count, place, name]];
}
// To the first timeline, by its tab.
- (void)first { [self tab:0]; }
- (void)tab:(int)i {
  double w = 402.0 / 3;
  [self from:CGPointMake(w * i + w / 2, self.host ? 85 : self.Y0) to:CGPointMake(w * i + w / 2, self.host ? 85 : self.Y0) in:0 gap:0 hold:0.05];
  [self play:[NSString stringWithFormat:@"tab %d", i] expect:i];
}
- (double)Y0 { return 135; }
- (void)go {
  self.paths = [NSMutableArray new];
  [NSThread sleepForTimeInterval:8];
  [self say:@"check 0 0 opened"];
  int place = 0;
  for (int k = 0; k < 2; k++) for (NSNumber *t in @[@0.3, @0.45, @0.7]) for (int i = 0; i < 4; i++) {
    BOOL on = i < 2;
    place += on ? 1 : -1;
    [self x:on ? 345 : 55 to:on ? 65 : 335 in:t.doubleValue gap:0];
    [self play:[NSString stringWithFormat:@"%@ in %.2f", on ? @"on" : @"back", t.doubleValue] expect:place];
  }
  for (int k = 0; k < 2; k++) for (NSNumber *g in @[@0.05, @0.2, @0.4, @0.7, @1.1]) {
    double gap = g.doubleValue, t = 0.4;
    [self x:345 to:65 in:t gap:0]; [self x:345 to:65 in:t gap:gap]; [self play:[NSString stringWithFormat:@"two on, %.2f apart", gap] expect:2];
    [self x:55 to:335 in:t gap:0]; [self x:55 to:335 in:t gap:gap]; [self play:[NSString stringWithFormat:@"two back, %.2f apart", gap] expect:0];
    [self x:345 to:65 in:t gap:0]; [self x:55 to:335 in:t gap:gap]; [self play:[NSString stringWithFormat:@"on and back, %.2f apart", gap] expect:0];
    [self x:345 to:65 in:t gap:0]; [self x:345 to:65 in:t gap:gap]; [self x:55 to:335 in:t gap:gap]; [self x:55 to:335 in:t gap:gap]; [self play:[NSString stringWithFormat:@"there and back, %.2f apart", gap] expect:0];
  }
  for (NSNumber *g in @[@0.05, @0.15, @0.3, @0.5]) for (NSNumber *h in @[@0.05, @0.4]) {
    [self x:345 to:65 in:0.4 gap:0]; [self from:CGPointMake(200, self.Y) to:CGPointMake(200, self.Y) in:0 gap:g.doubleValue hold:h.doubleValue];
    [self play:[NSString stringWithFormat:@"on, and touched %.2f later for %.2f", g.doubleValue, h.doubleValue] expect:-1];
    [self x:55 to:335 in:0.4 gap:0]; [self from:CGPointMake(200, self.Y) to:CGPointMake(200, self.Y) in:0 gap:g.doubleValue hold:h.doubleValue];
    [self play:[NSString stringWithFormat:@"back, and touched %.2f later for %.2f", g.doubleValue, h.doubleValue] expect:-1];
  }
  srand48(7);
  for (int i = 0; i < 14; i++) {
    NSMutableString *name = [NSMutableString stringWithString:@"any:"];
    int n = 2 + (int)(drand48() * 4);
    for (int k = 0; k < n; k++) {
      double gap = k ? 0.05 + drand48() * 0.9 : 0, len = 120 + drand48() * 170, time = 0.3 + drand48() * 0.4, dy = (drand48() - 0.5) * 100;
      BOOL on = drand48() < 0.6 - 0.2 * (i % 2);
      [name appendFormat:@" %@%.0f/%.2f+%.2f", on ? @"on" : @"back", len, time, gap];
      double a = on ? 345 : 55;
      [self from:CGPointMake(a, self.Y) to:CGPointMake(a + (on ? -len : len), self.Y + dy) in:time gap:gap hold:0];
    }
    [self play:name expect:-1];
  }
  [self say:@"end"];
}
- (void)images {
  self.paths = [NSMutableArray new];
  [NSThread sleepForTimeInterval:8];
  [self say:@"check 0 0 opened"];
  NSString *where = [NSString stringWithContentsOfURL:[NSURL URLWithString:@"http://localhost:8099/where"] encoding:NSUTF8StringEncoding error:nil];
  NSArray *at = [where componentsSeparatedByString:@","];
  [self say:[NSString stringWithFormat:@"button at %@", where]];
  for (int k = 0; k < 9; k++) {
    // An image, a button under it, an image, ... and words.
    BOOL words = k == 8, button = !words && k % 2;
    double t = k % 4 < 2 ? 0.45 : 0.7, x = 345;
    self.Y = words ? 225 : k % 3 ? 440 : 480;
    if (button && at.count == 2) { x = [at[0] doubleValue]; self.Y = [at[1] doubleValue] + 62; }
    [self x:x to:x - 270 in:t gap:0]; [self play:[NSString stringWithFormat:@"on from %@ in %.2f", words ? @"words" : button ? @"button" : @"image", t] expect:1];
    self.Y = 225;
    [self x:55 to:335 in:0.45 gap:0];
    [self play:@"back" expect:0];
  }
  [self say:@"end"];
}
- (void)testImages { [[[XCUIApplication alloc] initWithBundleIdentifier:@"com.apple.mobilesafari"] activate]; [self images]; }
- (void)testImagesHost { [[XCUIApplication new] launch]; [self images]; }
- (void)testHost { self.host = YES; [[XCUIApplication new] launch]; [self go]; }
- (void)testPlain { XCUIApplication *app = [XCUIApplication new]; app.launchEnvironment = @{@"LAB": @"plain"}; [app launch]; [self go]; }
- (void)lands {
  self.paths = [NSMutableArray new];
  [NSThread sleepForTimeInterval:12];
  [self say:@"check 0 0 opened"];
  // Each finger played by itself: of two in one record, the second is at times left out.
  for (int k = 0; k < 7; k++) {
    [self x:345 to:85 in:0.35 gap:0]; [self play:@"slow on, first" expect:1];
    [self x:345 to:85 in:0.35 gap:0]; [self play:@"slow on" expect:2];
    [self x:55 to:315 in:0.4 gap:0]; [self play:@"slow home, first" expect:1];
    [self x:55 to:315 in:0.4 gap:0]; [self play:@"slow home" expect:0];
  }
  [self say:@"end"];
}
- (void)testTop {
  for (NSString *bar in @[@"asked"]) {
    XCUIApplication *app = [XCUIApplication new];
    app.launchEnvironment = @{@"BAR": bar};
    [app launch];
    self.paths = [NSMutableArray new]; self.until = 0;
    [NSThread sleepForTimeInterval:12];
    XCUIElement *b = app.tabBars.buttons[@"home"].firstMatch;
    CGRect f = b.frame;
    [self say:[NSString stringWithFormat:@"BAR %@ home at %.0f %.0f %.0f %.0f", bar, f.origin.x, f.origin.y, f.size.width, f.size.height]];
    CGPoint at = CGPointMake(CGRectGetMidX(f), CGRectGetMidY(f));
    // At rest, or a while after a flick either way.
    int n = [bar isEqual:@"native"] ? 3 : 16;
    for (int k = 0; k < n; k++) {
      int kind = (int[]){4, 6, 4, 6, 4, 3, 6, 0}[k % 8];
      NSString *how = @"at rest";
      if (kind > 2) {
        BOOL on = kind % 2;
        [self from:CGPointMake(200, on ? 600 : 260) to:CGPointMake(204, on ? 260 : 600) in:0.15 gap:0 hold:0];
        id r = [[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"flick" interfaceOrientation:1];
        for (id p in self.paths) [r addPointerEventPath:p];
        self.paths = [NSMutableArray new]; self.until = 0;
        [r synthesizeWithError:nil];
        [NSThread sleepForTimeInterval:kind > 4 ? 0.5 : 0.15];
        how = [NSString stringWithFormat:@"%@ after a flick %@", kind > 4 ? @"0.5" : @"0.15", on ? @"on" : @"back"];
      }
      [self from:at to:at in:0 gap:0 hold:0.06];
      // The page puts itself down again 2.6 s after a tap (serve.mjs).
      [self play:[NSString stringWithFormat:@"%@ %d %@", bar, k, how] expect:0];
      [NSThread sleepForTimeInterval:5.5];
    }
    [app terminate];
  }
  [self say:@"end"];
}
- (void)testLands { [[[XCUIApplication alloc] initWithBundleIdentifier:@"com.apple.mobilesafari"] activate]; [self lands]; }
- (void)testLandsHost { [[XCUIApplication new] launch]; [self lands]; }
- (void)testSafari { [[[XCUIApplication alloc] initWithBundleIdentifier:@"com.apple.mobilesafari"] activate]; [self go]; }
@end
