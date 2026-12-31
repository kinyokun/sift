// Exercise the production conversion on a private macOS pasteboard.
#import "../src-tauri/src/handoff/file_clipboard.m"
#include <assert.h>

int main(void) {
    @autoreleasepool {
        NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
        @try {
            [board clearContents];
            assert([board setString:@"keep" forType:NSPasteboardTypeString]);
            const char *invalid[] = {"/tmp/one.jpg", "relative.nef"};
            NSInteger generation = board.changeCount;
            assert(!writeFileURLs(board, invalid, 2));
            assert(board.changeCount == generation);
            assert([[board stringForType:NSPasteboardTypeString] isEqual:@"keep"]);

            const char *valid[] = {"/tmp/照片 #1%.jpg", "/tmp/二.NEF", "/tmp/二.xmp"};
            assert(writeFileURLs(board, valid, 3));
            NSArray<NSURL *> *urls = [board readObjectsForClasses:@[NSURL.class]
                options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
            assert(urls.count == 3);
            for (NSUInteger i = 0; i < urls.count; i++) {
                assert([urls[i].path isEqual:[NSString stringWithUTF8String:valid[i]]]);
            }
        } @finally {
            [board releaseGlobally];
        }
        puts("Private pasteboard preserved on failure. Three ordered file URLs round-tripped.");
    }
    return 0;
}
