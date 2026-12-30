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
  int n = MAX(1, (int)round(time / 0.008));
  if (a.x != b.x || a.y != b.y) for (int i = 1; i <= n; i++) {
    double f = (double)i / n;
    [p moveToPoint:CGPointMake(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f) atOffset:t + time * f];
  }
  [p liftUpAtOffset:t + time + hold];
  [self.paths addObject:p];
  self.until = t + time + hold;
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
  [NSThread sleepForTimeInterval:1.5];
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
  // Flicks as quick as they come, one at a time.
  for (NSNumber *t in @[@0.05, @0.07, @0.09, @0.12, @0.16, @0.25]) for (int i = 0; i < 4; i++) {
    BOOL on = i < 2;
    place += on ? 1 : -1;
    [self x:on ? 330 : 70 to:on ? 130 : 270 in:t.doubleValue gap:0];
    [self play:[NSString stringWithFormat:@"%@ in %.2f", on ? @"on" : @"back", t.doubleValue] expect:place];
    if (i == 3) { [self x:70 to:270 in:0.3 gap:0]; if (!self.host) [self play:@"make sure" expect:-1]; else { [self.paths removeAllObjects]; self.until = 0; } }
  }
  for (NSNumber *g in @[@0.03, @0.1, @0.2, @0.3, @0.45, @0.7]) {
    double gap = g.doubleValue;
    [self x:340 to:120 in:0.16 gap:0]; [self x:340 to:120 in:0.16 gap:gap]; [self play:[NSString stringWithFormat:@"two on, %.2f apart", gap] expect:2];
    [self x:60 to:280 in:0.16 gap:0]; [self x:60 to:280 in:0.16 gap:gap]; [self play:[NSString stringWithFormat:@"two back, %.2f apart", gap] expect:0];
    [self x:340 to:120 in:0.16 gap:0]; [self x:60 to:280 in:0.16 gap:gap]; [self play:[NSString stringWithFormat:@"on and back, %.2f apart", gap] expect:0];
  }
  for (NSNumber *g in @[@0.02, @0.06, @0.1, @0.15, @0.25]) for (NSNumber *h in @[@0.03, @0.3]) {
    [self x:340 to:120 in:0.16 gap:0]; [self from:CGPointMake(200, self.Y) to:CGPointMake(200, self.Y) in:0 gap:g.doubleValue hold:h.doubleValue];
    [self play:[NSString stringWithFormat:@"on, and touched %.2f later for %.2f", g.doubleValue, h.doubleValue] expect:-1];
    [self x:60 to:280 in:0.16 gap:0]; [self from:CGPointMake(200, self.Y) to:CGPointMake(200, self.Y) in:0 gap:g.doubleValue hold:h.doubleValue];
    [self play:[NSString stringWithFormat:@"back, and touched %.2f later for %.2f", g.doubleValue, h.doubleValue] expect:-1];
  }
  srand48(7);
  for (int i = 0; i < 15; i++) {
    NSMutableString *name = [NSMutableString stringWithString:@"any:"];
    int n = 2 + (int)(drand48() * 4);
    for (int k = 0; k < n; k++) {
      double gap = k ? 0.03 + drand48() * 0.5 : 0, len = 60 + drand48() * 200, time = 0.05 + drand48() * 0.2, dy = (drand48() - 0.5) * 120;
      BOOL on = drand48() < 0.5;
      [name appendFormat:@" %@%.0f/%.2f+%.2f", on ? @"on" : @"back", len, time, gap];
      double a = on ? 340 : 60;
      [self from:CGPointMake(a, self.Y) to:CGPointMake(a + (on ? -len : len), self.Y + dy) in:time gap:gap hold:0];
    }
    [self play:name expect:-1];
  }
  [self say:@"end"];
}
- (void)testHost { self.host = YES; [[XCUIApplication new] launch]; [self go]; }
- (void)testPlain { XCUIApplication *app = [XCUIApplication new]; app.launchEnvironment = @{@"LAB": @"plain"}; [app launch]; [self go]; }
- (void)testSafari { [[[XCUIApplication alloc] initWithBundleIdentifier:@"com.apple.mobilesafari"] activate]; [self go]; }
@end
