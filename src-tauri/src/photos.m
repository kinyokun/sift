// Apple Photos (PhotoKit) bridge for iOS (saving Live Photos/stills) and macOS
// (authorized album browsing and original-asset export into a workspace folder).
// Called from `photos.rs`.

#import <Foundation/Foundation.h>
#import <Photos/Photos.h>
#import <TargetConditionals.h>
#include <string.h>
#include <stdlib.h>

static void report(char *err, int cap, NSString *message) {
    if (err && cap > 0) {
        strlcpy(err, message.UTF8String ?: "unknown error", (size_t)cap);
    }
}

void sift_photos_free(char *ptr) {
    if (ptr) {
        free(ptr);
    }
}

/// Adds `still` (and `movie` as its Live Photo video, when not NULL) to the
/// photo library as one asset. Returns 1 when saved, -1 when the user has not
/// allowed adding photos, 0 on any other failure. Must not be called on the
/// main thread: it waits for the system, which may first ask the user.
int sift_photos_save(const char *still, const char *movie, char *err, int cap) {
    @autoreleasepool {
        dispatch_semaphore_t asked = dispatch_semaphore_create(0);
        __block PHAuthorizationStatus status = PHAuthorizationStatusNotDetermined;
        [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelAddOnly
                                                   handler:^(PHAuthorizationStatus answer) {
                                                       status = answer;
                                                       dispatch_semaphore_signal(asked);
                                                   }];
        dispatch_semaphore_wait(asked, DISPATCH_TIME_FOREVER);
        if (status != PHAuthorizationStatusAuthorized && status != PHAuthorizationStatusLimited) {
            report(err, cap, @"not allowed to add to the photo library");
            return -1;
        }

        NSURL *stillUrl = [NSURL fileURLWithPath:@(still)];
        NSURL *movieUrl = movie ? [NSURL fileURLWithPath:@(movie)] : nil;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block BOOL ok = NO;
        __block NSString *message = nil;
        [PHPhotoLibrary.sharedPhotoLibrary
            performChanges:^{
                PHAssetCreationRequest *request = [PHAssetCreationRequest creationRequestForAsset];
                PHAssetResourceCreationOptions *photo = [PHAssetResourceCreationOptions new];
                photo.originalFilename = stillUrl.lastPathComponent;
                [request addResourceWithType:PHAssetResourceTypePhoto fileURL:stillUrl options:photo];
                if (movieUrl) {
                    PHAssetResourceCreationOptions *video = [PHAssetResourceCreationOptions new];
                    video.originalFilename = movieUrl.lastPathComponent;
                    [request addResourceWithType:PHAssetResourceTypePairedVideo fileURL:movieUrl options:video];
                }
            }
            completionHandler:^(BOOL success, NSError *error) {
                ok = success;
                message = error.localizedDescription;
                dispatch_semaphore_signal(done);
            }];
        dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
        if (!ok) {
            report(err, cap, message ?: @"the photo library did not take the file");
        }
        return ok ? 1 : 0;
    }
}

#if TARGET_OS_OSX

static BOOL request_read_auth(void) {
    PHAuthorizationStatus cur = [PHPhotoLibrary authorizationStatusForAccessLevel:PHAccessLevelReadWrite];
    if (cur == PHAuthorizationStatusAuthorized || cur == PHAuthorizationStatusLimited) {
        return YES;
    }
    if (cur == PHAuthorizationStatusDenied || cur == PHAuthorizationStatusRestricted) {
        return NO;
    }
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block PHAuthorizationStatus answer = PHAuthorizationStatusDenied;
    [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelReadWrite
                                               handler:^(PHAuthorizationStatus status) {
                                                   answer = status;
                                                   dispatch_semaphore_signal(sem);
                                               }];
    dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
    return (answer == PHAuthorizationStatusAuthorized || answer == PHAuthorizationStatusLimited);
}

static PHFetchOptions *image_fetch_options(void) {
    PHFetchOptions *opts = [PHFetchOptions new];
    opts.predicate = [NSPredicate predicateWithFormat:@"mediaType == %d", (int)PHAssetMediaTypeImage];
    opts.sortDescriptors = @[ [NSSortDescriptor sortDescriptorWithKey:@"creationDate" ascending:NO] ];
    return opts;
}

/// Lists Apple Photos smart albums + user albums containing at least one image.
/// Requests read authorization first (which pops the native macOS permission dialog).
/// Returns 1 on success (setting *out_json to a malloc'd UTF-8 JSON array),
/// -1 if permission was denied/restricted, 0 on other error.
int sift_photos_list_albums(char **out_json, char *err, int cap) {
    @autoreleasepool {
        if (!request_read_auth()) {
            report(err, cap, @"denied");
            return -1;
        }

        NSMutableArray<NSDictionary *> *list = [NSMutableArray array];
        PHFetchOptions *imgOpts = image_fetch_options();

        // Synthetic "All Photos" entry at the top (matches Apple Photos' Library view).
        PHFetchResult<PHAsset *> *allAssets = [PHAsset fetchAssetsWithOptions:imgOpts];
        if (allAssets.count > 0) {
            [list addObject:@{
                @"id": @"__all__",
                @"title": @"",
                @"count": @(allAssets.count),
                @"kind": @"all"
            }];
        }

        // Useful smart albums in a clean order.
        NSArray<NSNumber *> *smartSubtypes = @[
            @(PHAssetCollectionSubtypeSmartAlbumFavorites),
            @(PHAssetCollectionSubtypeSmartAlbumRecentlyAdded),
            @(PHAssetCollectionSubtypeSmartAlbumRAW),
            @(PHAssetCollectionSubtypeSmartAlbumLivePhotos),
            @(PHAssetCollectionSubtypeSmartAlbumDepthEffect),
            @(PHAssetCollectionSubtypeSmartAlbumPanoramas),
            @(PHAssetCollectionSubtypeSmartAlbumSelfPortraits),
            @(PHAssetCollectionSubtypeSmartAlbumScreenshots),
        ];
        NSMutableSet<NSString *> *seen = [NSMutableSet set];
        for (NSNumber *sub in smartSubtypes) {
            PHFetchResult<PHAssetCollection *> *cols =
                [PHAssetCollection fetchAssetCollectionsWithType:PHAssetCollectionTypeSmartAlbum
                                                         subtype:(PHAssetCollectionSubtype)sub.integerValue
                                                         options:nil];
            for (PHAssetCollection *col in cols) {
                if (!col.localIdentifier || [seen containsObject:col.localIdentifier]) continue;
                PHFetchResult<PHAsset *> *assets = [PHAsset fetchAssetsInAssetCollection:col options:imgOpts];
                if (assets.count == 0) continue;
                [seen addObject:col.localIdentifier];
                [list addObject:@{
                    @"id": col.localIdentifier,
                    @"title": col.localizedTitle ?: @"",
                    @"count": @(assets.count),
                    @"kind": @"smart"
                }];
            }
        }

        // User-created albums.
        PHFetchResult<PHAssetCollection *> *userCols =
            [PHAssetCollection fetchAssetCollectionsWithType:PHAssetCollectionTypeAlbum
                                                     subtype:PHAssetCollectionSubtypeAny
                                                     options:nil];
        for (PHAssetCollection *col in userCols) {
            if (!col.localIdentifier || [seen containsObject:col.localIdentifier]) continue;
            PHFetchResult<PHAsset *> *assets = [PHAsset fetchAssetsInAssetCollection:col options:imgOpts];
            if (assets.count == 0) continue;
            [seen addObject:col.localIdentifier];
            [list addObject:@{
                @"id": col.localIdentifier,
                @"title": col.localizedTitle ?: @"",
                @"count": @(assets.count),
                @"kind": @"album"
            }];
        }

        NSError *jsonErr = nil;
        NSData *data = [NSJSONSerialization dataWithJSONObject:list options:0 error:&jsonErr];
        if (!data || jsonErr) {
            report(err, cap, jsonErr.localizedDescription ?: @"failed to serialize albums");
            return 0;
        }
        NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        *out_json = strdup(json.UTF8String ?: "[]");
        return 1;
    }
}

static NSString *resource_filename(PHAssetResource *r) {
    if ([r respondsToSelector:@selector(filename)]) {
        NSString *name = [r valueForKey:@"filename"];
        if (name.length) return name;
    }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    return r.originalFilename;
#pragma clang diagnostic pop
}

static NSString *sanitize_component(NSString *name) {
    if (!name.length) return @"photo";
    NSString *base = [name lastPathComponent];
    NSCharacterSet *bad = [NSCharacterSet characterSetWithCharactersInString:@"/\\:\0"];
    NSArray<NSString *> *parts = [base componentsSeparatedByCharactersInSet:bad];
    NSString *clean = [parts componentsJoinedByString:@"_"];
    if (!clean.length || [clean isEqualToString:@"."] || [clean isEqualToString:@".."]) {
        return @"photo";
    }
    return clean;
}

static NSString *short_id(NSString *localId) {
    NSString *first = [[localId componentsSeparatedByString:@"/"] firstObject] ?: localId;
    if (first.length > 8) return [first substringToIndex:8];
    return first.length ? first : @"asset";
}

typedef int (*sift_progress_cb)(int done, int total, void *ctx);

/// Exports original image resources (still + RAW counterpart + Live Photo movie)
/// from `album_id` into `dest_dir`. Keeps original filenames and creation dates,
/// and skips files that already exist with non-zero size so re-opening is fast.
/// Returns exported asset count (>= 0), -1 if denied, -2 if cancelled, -3 on error.
int sift_photos_export_album(const char *album_id,
                             const char *dest_dir,
                             int limit,
                             sift_progress_cb on_progress,
                             void *ctx,
                             char *err,
                             int cap) {
    @autoreleasepool {
        if (!request_read_auth()) {
            report(err, cap, @"denied");
            return -1;
        }

        NSString *aid = @(album_id ?: "__all__");
        NSString *dest = @(dest_dir ?: "");
        NSFileManager *fm = [NSFileManager defaultManager];
        NSError *dirErr = nil;
        if (![fm createDirectoryAtPath:dest withIntermediateDirectories:YES attributes:nil error:&dirErr]) {
            report(err, cap, dirErr.localizedDescription ?: @"failed to create workspace directory");
            return -3;
        }

        PHFetchOptions *imgOpts = image_fetch_options();
        PHFetchResult<PHAsset *> *assets = nil;
        if ([aid isEqualToString:@"__all__"]) {
            assets = [PHAsset fetchAssetsWithOptions:imgOpts];
        } else {
            PHFetchResult<PHAssetCollection *> *cols =
                [PHAssetCollection fetchAssetCollectionsWithLocalIdentifiers:@[ aid ] options:nil];
            PHAssetCollection *col = cols.firstObject;
            if (!col) {
                report(err, cap, @"album not found");
                return -3;
            }
            assets = [PHAsset fetchAssetsInAssetCollection:col options:imgOpts];
        }

        NSUInteger total = assets.count;
        if (limit > 0 && (NSUInteger)limit < total) {
            total = (NSUInteger)limit;
        }

        PHAssetResourceManager *mgr = [PHAssetResourceManager defaultManager];
        PHAssetResourceRequestOptions *reqOpts = [PHAssetResourceRequestOptions new];
        reqOpts.networkAccessAllowed = YES;

        // Track stems used by earlier assets in this run so distinct shots with identical filenames
        // (e.g. IMG_0001 from two cameras) do not overwrite each other, while RAW+JPG+MOV of the same
        // asset keep the exact same stem so Sift pairs them automatically.
        NSMutableSet<NSString *> *usedStems = [NSMutableSet set];
        int exported = 0;

        for (NSUInteger i = 0; i < total; i++) {
            if (on_progress && !on_progress((int)i, (int)total, ctx)) {
                return -2;
            }
            @autoreleasepool {
                PHAsset *asset = [assets objectAtIndex:i];
                NSArray<PHAssetResource *> *resources = [PHAssetResource assetResourcesForAsset:asset];

                // Prefer original Photo + AlternatePhoto (RAW) + PairedVideo (Live Photo).
                NSMutableArray<PHAssetResource *> *chosen = [NSMutableArray array];
                PHAssetResource *primary = nil;
                for (PHAssetResource *r in resources) {
                    if (r.type == PHAssetResourceTypePhoto) {
                        primary = r;
                        [chosen addObject:r];
                    } else if (r.type == PHAssetResourceTypeAlternatePhoto ||
                               r.type == PHAssetResourceTypePairedVideo) {
                        [chosen addObject:r];
                    }
                }
                if (!primary) {
                    for (PHAssetResource *r in resources) {
                        if (r.type == PHAssetResourceTypeFullSizePhoto) {
                            primary = r;
                            [chosen addObject:r];
                            break;
                        }
                    }
                }
                if (chosen.count == 0) continue;

                NSString *primaryName = sanitize_component(resource_filename(primary ?: chosen.firstObject));
                NSString *baseStem = [primaryName stringByDeletingPathExtension];
                if (!baseStem.length) baseStem = short_id(asset.localIdentifier);
                NSString *stemKey = baseStem.lowercaseString;
                NSString *stem = baseStem;
                if ([usedStems containsObject:stemKey]) {
                    stem = [NSString stringWithFormat:@"%@_%@", baseStem, short_id(asset.localIdentifier)];
                    stemKey = stem.lowercaseString;
                }
                [usedStems addObject:stemKey];

                BOOL anyOk = NO;
                for (PHAssetResource *r in chosen) {
                    NSString *orig = sanitize_component(resource_filename(r));
                    NSString *ext = orig.pathExtension;
                    if (!ext.length) {
                        ext = (r.type == PHAssetResourceTypePairedVideo) ? @"MOV" : @"JPG";
                    }
                    NSString *fileName = [NSString stringWithFormat:@"%@.%@", stem, ext];
                    NSString *outPath = [dest stringByAppendingPathComponent:fileName];

                    // Reuse already-exported non-empty file for instant re-opening.
                    NSDictionary *existing = [fm attributesOfItemAtPath:outPath error:nil];
                    if (existing && [existing[NSFileSize] unsignedLongLongValue] > 0) {
                        anyOk = YES;
                        continue;
                    }

                    NSString *tmpPath = [outPath stringByAppendingString:@".siftpart"];
                    [fm removeItemAtPath:tmpPath error:nil];
                    NSURL *tmpUrl = [NSURL fileURLWithPath:tmpPath];

                    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
                    __block NSError *writeErr = nil;
                    [mgr writeDataForAssetResource:r
                                            toFile:tmpUrl
                                           options:reqOpts
                                 completionHandler:^(NSError * _Nullable error) {
                                     writeErr = error;
                                     dispatch_semaphore_signal(sem);
                                 }];
                    dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

                    if (!writeErr) {
                        [fm removeItemAtPath:outPath error:nil];
                        if ([fm moveItemAtPath:tmpPath toPath:outPath error:nil]) {
                            if (asset.creationDate) {
                                [fm setAttributes:@{ NSFileModificationDate: asset.creationDate }
                                     ofItemAtPath:outPath
                                            error:nil];
                            }
                            anyOk = YES;
                        } else {
                            [fm removeItemAtPath:tmpPath error:nil];
                        }
                    } else {
                        [fm removeItemAtPath:tmpPath error:nil];
                    }
                }
                if (anyOk) exported++;
            }
        }
        if (on_progress) {
            on_progress((int)total, (int)total, ctx);
        }
        return exported;
    }
}

#endif
