#import <XCTest/XCTest.h>
/// Fingers that come and go at the times given, as XCTest's own gestures do not.
/// Each finger is a list of [seconds, x, y].
void fingers(NSArray<NSArray<NSArray<NSNumber *> *> *> *paths);
