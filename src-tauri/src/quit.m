// Lets the app finish writing before macOS ends it. Called from `quit.rs`.

#import <AppKit/AppKit.h>
#import <objc/runtime.h>

static int (*sift_quit_asked)(void);

static NSUInteger should_terminate(id self, SEL _cmd, NSApplication *app) {
    (void)self, (void)_cmd, (void)app;
    return (NSUInteger)sift_quit_asked();
}

/// Has `asked` answer every request to quit (the menu, the Dock, logging out)
/// with an NSApplicationTerminateReply. Returns 0 when the delegate already
/// answers them itself. Main thread only.
int sift_quit_hook(int (*asked)(void)) {
    id<NSApplicationDelegate> delegate = NSApp.delegate;
    if (!delegate) return 0;
    sift_quit_asked = asked;
    SEL name = @selector(applicationShouldTerminate:);
    if (!class_addMethod(object_getClass(delegate), name, (IMP)should_terminate, "Q@:@")) return 0;
    // NSApplication looks up what its delegate answers to only when it is set.
    NSApp.delegate = nil;
    NSApp.delegate = delegate;
    return 1;
}

void sift_quit_reply(int yes) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp replyToApplicationShouldTerminate:yes ? YES : NO];
    });
}

void sift_quit_again(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp terminate:nil];
    });
}
