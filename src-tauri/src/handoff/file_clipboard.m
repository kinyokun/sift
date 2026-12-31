#import <AppKit/AppKit.h>

// Build the entire ordered list before asking the pasteboard to change
// owners. NSURL construction here never resolves a link or skips a path.
static int writeFileURLs(NSPasteboard *board, const char *const *paths, size_t count) {
    if (!board || !count) return 0;
    NSMutableArray<NSURL *> *urls = [NSMutableArray arrayWithCapacity:count];
    for (size_t i = 0; i < count; i++) {
        if (!paths[i]) return 0;
        NSString *path = [NSString stringWithUTF8String:paths[i]];
        if (!path.isAbsolutePath) return 0;
        NSURL *url = [NSURL fileURLWithPath:path isDirectory:NO];
        if (!url) return 0;
        [urls addObject:url];
    }
    [board clearContents];
    return [board writeObjects:urls] ? 1 : 0;
}

int sift_copy_file_urls(const char *const *paths, size_t count) {
    @autoreleasepool {
        return writeFileURLs([NSPasteboard generalPasteboard], paths, count);
    }
}
