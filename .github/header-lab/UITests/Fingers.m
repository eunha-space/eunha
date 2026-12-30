#import "Fingers.h"
@interface NSObject (Lab)
- (id)initForTouchAtPoint:(CGPoint)point offset:(double)offset;
- (void)moveToPoint:(CGPoint)point atOffset:(double)offset;
- (void)liftUpAtOffset:(double)offset;
- (id)initWithName:(NSString *)name;
- (void)addPointerEventPath:(id)path;
- (BOOL)synthesizeWithError:(NSError **)error;
@end
void fingers(NSArray<NSArray<NSArray<NSNumber *> *> *> *paths) {
    id record = [[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"fingers"];
    for (NSArray<NSArray<NSNumber *> *> *path in paths) {
        id finger = nil;
        for (NSArray<NSNumber *> *at in path) {
            CGPoint point = CGPointMake(at[1].doubleValue, at[2].doubleValue);
            if (!finger) finger = [[NSClassFromString(@"XCPointerEventPath") alloc] initForTouchAtPoint:point offset:at[0].doubleValue];
            else [finger moveToPoint:point atOffset:at[0].doubleValue];
        }
        [finger liftUpAtOffset:path.lastObject[0].doubleValue + 0.005];
        [record addPointerEventPath:finger];
    }
    NSError *error = nil;
    if (![record synthesizeWithError:&error]) NSLog(@"fingers error %@", error);
}
