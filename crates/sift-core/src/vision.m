// Native face & eye-landmark detection on Apple platforms via Vision.framework.
// Compiled only when targeting macOS / iOS (`build.rs`).

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct {
    float x;
    float y;
    float w;
    float h;
    float score;
    float left_eye_x;
    float left_eye_y;
    float right_eye_x;
    float right_eye_y;
} SiftVisionFace;

static BOOL sift_region_center(
    VNFaceLandmarkRegion2D *region,
    CGRect box,
    float *out_x,
    float *out_y
) {
    if (!region || region.pointCount == 0) {
        return NO;
    }
    const CGPoint *pts = region.normalizedPoints;
    if (!pts) {
        return NO;
    }
    double sx = 0.0;
    double sy = 0.0;
    NSUInteger n = region.pointCount;
    for (NSUInteger i = 0; i < n; i++) {
        sx += pts[i].x;
        sy += pts[i].y;
    }
    double mx = sx / (double)n;
    double my = sy / (double)n;
    // Vision uses bottom-left normalized coordinates for both boundingBox and landmark points.
    *out_x = (float)(box.origin.x + mx * box.size.width);
    *out_y = (float)(1.0 - (box.origin.y + my * box.size.height));
    return YES;
}

/// Detects faces and eye centres in a tightly-packed RGB24 image.
/// Returns the number of faces written to `out` (>= 0), or -1 on error.
int sift_vision_detect_faces(
    const uint8_t *rgb,
    uint32_t width,
    uint32_t height,
    SiftVisionFace *out,
    int max_out
) {
    if (!rgb || width == 0 || height == 0 || (!out && max_out > 0)) {
        return -1;
    }
    @autoreleasepool {
        size_t px_count = (size_t)width * (size_t)height;
        size_t rgba_len = px_count * 4;
        uint8_t *rgba = (uint8_t *)malloc(rgba_len);
        if (!rgba) {
            return -1;
        }
        const uint8_t *src = rgb;
        uint8_t *dst = rgba;
        for (size_t i = 0; i < px_count; i++) {
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            dst[3] = 255;
            src += 3;
            dst += 4;
        }

        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if (!cs) {
            free(rgba);
            return -1;
        }
        CGDataProviderRef provider = CGDataProviderCreateWithData(NULL, rgba, rgba_len, NULL);
        if (!provider) {
            CGColorSpaceRelease(cs);
            free(rgba);
            return -1;
        }
        CGImageRef cg = CGImageCreate(
            width,
            height,
            8,
            32,
            (size_t)width * 4,
            cs,
            (CGBitmapInfo)(kCGBitmapByteOrderDefault | kCGImageAlphaNoneSkipLast),
            provider,
            NULL,
            false,
            kCGRenderingIntentDefault
        );
        CGDataProviderRelease(provider);
        CGColorSpaceRelease(cs);
        if (!cg) {
            free(rgba);
            return -1;
        }

        VNDetectFaceLandmarksRequest *req = [[VNDetectFaceLandmarksRequest alloc] init];
#if defined(__MAC_10_15) || defined(__IPHONE_13_0)
        // Avoid `@available(...)`: under MACOSX_DEPLOYMENT_TARGET=10.13, Clang emits a call
        // to `___isPlatformVersionAtLeast` from libclang_rt, which rustc's `-nodefaultlibs`
        // link step does not pull in.
        if ([req respondsToSelector:@selector(setConstellation:)]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
            req.constellation = VNRequestFaceLandmarksConstellation76Points;
#pragma clang diagnostic pop
        }
#endif
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:cg options:@{}];
        NSError *err = nil;
        BOOL ok = [handler performRequests:@[req] error:&err];
        CGImageRelease(cg);
        free(rgba);
        if (!ok || err != nil) {
            return -1;
        }

        NSArray<VNFaceObservation *> *results = req.results;
        int written = 0;
        for (VNFaceObservation *obs in results) {
            if (written >= max_out) {
                break;
            }
            if (obs.confidence < 0.55f) {
                continue;
            }
            CGRect box = obs.boundingBox;
            float x = (float)box.origin.x;
            float y = (float)(1.0 - (box.origin.y + box.size.height));
            float w = (float)box.size.width;
            float h = (float)box.size.height;

            float lx = 0.0f, ly = 0.0f, rx = 0.0f, ry = 0.0f;
            BOOL has_l = NO, has_r = NO;
            VNFaceLandmarks2D *lm = obs.landmarks;
            if (lm) {
                has_l = sift_region_center(lm.leftPupil, box, &lx, &ly)
                    || sift_region_center(lm.leftEye, box, &lx, &ly);
                has_r = sift_region_center(lm.rightPupil, box, &rx, &ry)
                    || sift_region_center(lm.rightEye, box, &rx, &ry);
            }
            if (!has_l && !has_r) {
                lx = x + w * 0.30f;
                ly = y + h * 0.38f;
                rx = x + w * 0.70f;
                ry = y + h * 0.38f;
            } else if (!has_l) {
                lx = rx;
                ly = ry;
            } else if (!has_r) {
                rx = lx;
                ry = ly;
            }
            if (lx > rx) {
                float tx = lx, ty = ly;
                lx = rx; ly = ry;
                rx = tx; ry = ty;
            }

            SiftVisionFace f;
            f.x = x;
            f.y = y;
            f.w = w;
            f.h = h;
            f.score = obs.confidence;
            f.left_eye_x = lx;
            f.left_eye_y = ly;
            f.right_eye_x = rx;
            f.right_eye_y = ry;
            out[written++] = f;
        }
        return written;
    }
}
