# Sift Privacy Notice

[中文](PRIVACY.md)

Updated January 1, 2027. This notice covers Sift 0.22.x and 0.23.x, including 0.23.2. For Sift 0.10.0 on Windows, see the separate section just before Contact and feedback.

## Culling on your device

Sift requires no account. Browsing, culling, developing photos and detecting faces, animals and eyes all run on your device. These features do not send photos, filenames, camera metadata or detection results to the developer. Sift does not include usage analytics. The Nikon helper in official desktop builds communicates with Sift over a loopback connection on your device.

When you open a folder, Sift scans it and its subfolders for photos and reads filenames, previews and metadata. Files can contain camera serial numbers, capture times and GPS coordinates. Sift can remember and reopen the last folder at startup.

In 0.23.2, Sift can use a camera serial number or a manufacturer’s internal camera identifier to group bursts and time-lapse sequences by camera. Sift may cache the identifier in the local folder index even when groups are expanded. Clearing the cache removes this index. Opening the folder can rebuild it. For cameras of the same model, Sift may display the last four characters of the serial number and keep that label with local filters or clock adjustments.

## Where your edits go

By default, the desktop app saves flags, tags, looks, crops, rotations, exposure, curves, custom order, and which photos you have viewed or set aside in a .sift.json file beside your photos. On a NAS, shared folder or synced drive, other people with access and sync services may also read these records. You can turn off “Keep results in the photo folder” in Settings → Storage & Sync.

By default, setting a star rating can change the rating field inside a photo, including some unlocked RAW files. If Sift cannot store it there or the photo is locked, it uses a matching .xmp sidecar. When “Keep RAW star ratings in .xmp files” is enabled in Settings → Storage & Sync, rating or clearing stars leaves the RAW file unchanged. JPEG and HEIF ratings work as before. In either mode, Sift may also update ratings in existing Nikon .nksc, Capture One .cos and DxO .dop files.

“Sync flags & tags with XMP” in Settings → Storage & Sync is on by default. When enabled, Sift reads and writes XMP flags and tags and writes RAW exposure and curve adjustments to XMP sidecars. Rating writes are independent of both settings. Turning these settings off leaves existing records in place.

“Cull on this device only” in Settings → Storage & Sync keeps new marks, ratings and edits local and pauses folder and XMP sync. Operations already sent may still finish. Sift asks before resuming sync. Writing local ratings back takes a separate confirmation. Manual exports still create files in the destination.

Sift stores combined filters, selections, the time difference between two cameras, review candidate paths and round progress on this device. They stay out of the shared .sift.json. Face positions and eye detection results may be cached locally. Sift matches nearby positions between photos without building an identity profile.

## System photo libraries

On macOS, opening an album in Photos requests read and write access. Sift lists authorized albums and copies originals, paired RAW files and Live Photo videos in the selected range into a local working folder. The system may download them from iCloud. Culling changes the working copies and leaves the system library unchanged.

On mobile, imports go into the app’s Documents folder. On iOS, saving to Photos requests permission to add items. You can change library permissions in system settings. Manage files already copied separately.

## Local transfer

Opening Local Transfer starts a temporary HTTP server. Anyone who can reach that address may see the folder name before pairing. After scanning the QR code or entering the pairing code, the receiving browser uses a session cookie for access. It can see shared filenames, sizes and thumbnails, download files with their original metadata and send files to Sift Inbox in that folder.

Transfers are unencrypted. Use a trusted network and keep the QR code and pairing code private. Closing the panel stops new connections. Copies already sent or received remain on the respective devices.

## Software updates

On Windows, if WebView2 is missing, the installer may contact Microsoft to download and install it.

Official macOS and Windows builds check for updates after launch and every six hours by default. They can download new versions in the background. Sift contacts GitHub Releases and the mirrors ghfast.top and gh-proxy.com for manifests, patches or full update packages. These services may see your IP address and requested paths, which can reveal your platform and version. Update requests contain no photos or culling records.

You can turn off “Update automatically” in Settings → About. Manual checks and downloads still use the network.

## Other apps and services

Clicking the map button in photo information opens an Apple Maps link containing the photo’s coordinates and filename. Project, download and licence links open the corresponding sites in your browser.

Sift stores your default editor and file extension preferences on this device. When you use external editing, Sift passes each editor the paths of the files assigned to it.

When you copy pictures or files, drag files out or open a photo in an external editor, the system clipboard or receiving app gets the content or file paths. Copying defaults to the current picture. For JPEG file copies, Sift temporarily stores edited JPEGs in its local cache without the source camera metadata. In 0.23.2, Sift normally keeps the two most recent successful batches and tries to remove copies older than 24 hours after startup or on the next successful JPEG file copy. Modified files and files it cannot delete may remain. The cache button does not clear these temporary files. Windows may retain or sync supported clipboard content if you enable clipboard history or sync.

If you include originals or copy original files separately, the receiving app can read those files. Originals, pairs, videos and XMP sidecars may contain location data, camera details and areas outside your crop. Check the files and export options before sharing.

Share JPEG outputs a JPEG without camera metadata. File names and visible text, including watermarks, remain. Other export modes may include RAW files, videos and sidecars with location information.

## Storage and removal

Preferences, recent folders, per-folder progress, imported looks and watermarks are stored on your device. There is no single automatic expiry period for these records. Clear on the welcome screen removes the recent folders list and its covers, dates, counts and progress summaries. Folder sessions are kept. Filter and export presets, custom shortcuts, toolbar layout and external editor paths are stored locally. If you export a shortcut profile, Sift saves its name and key bindings in a file you choose.

Sift prunes some old cache files based on space usage. Clearing the cache in Settings → Storage & Sync removes thumbnails, previews, indexes and eye locations. Sift keeps Apple Photos working copies during automatic and manual cache cleanup. Back up important data, especially older copies that may still be in a system cache directory. Clearing the cache leaves settings, culling progress and originals, sidecars and exports outside the cache in place. Back up anything you want to keep before removing app data.

## Sift 0.10.0 on Windows

This section describes the Windows release of Sift 0.10.0. It requires no account and includes no usage analytics. Sift reads the folders you open, filenames, photos, previews and camera metadata to display and sort pictures. It processes photos and detects faces, animals and eyes on your computer. It does not send these inputs or results to the developer for processing. The Nikon helper communicates with Sift on the same computer over a loopback connection.

Sift keeps preferences, recent and last folder paths, per-folder progress, imported looks and watermarks on your computer. It may cache previews, thumbnails, metadata indexes and eye positions. Selecting “Clear” on the welcome screen removes the recent list. Clearing the cache in Settings removes cached data. Neither deletes saved folder sessions. These records have no fixed expiry. Back up anything you need before removing app data.

By default, Sift saves flags, tags, looks, crops, rotations and custom order by filename in .sift.json beside your photos. It also syncs flags and tags with XMP by default. You can turn off these two options separately in Settings. Existing records remain. Anyone with access to a shared folder and services syncing that folder may read them.

Star ratings are written independently of those switches. They can change metadata in a photo, including some RAW files, or go into an .xmp sidecar. Sift may also update existing Nikon .nksc, Capture One .cos and DxO .dop files. Version 0.10.0 has no device-only rating mode.

Copying a picture puts its pixels on the system clipboard. Depending on your Windows settings, the system may retain or sync supported clipboard content. Dragging files out or opening them in another editor gives the receiving app their paths and access to the files. Exports and originals can include location and other metadata.

The sections on local transfer and software updates above also apply to 0.10.0, including the possible WebView2 download during installation. Anyone who can reach the transfer page may see the folder name before pairing. A paired browser can see filenames, sizes and thumbnails, download originals and send files to Sift Inbox over unencrypted HTTP. Close the panel to stop new connections. Copies already transferred remain on each device.

By default, Sift checks GitHub Releases, ghfast.top and gh-proxy.com at launch and every six hours and can download updates in the background. These services can see your IP address and requested paths. You can disable “Update automatically” in Settings. Manual checks and links you open still contact external sites. Version 0.10.0 has no Apple Maps button.

## Contact and feedback

GitHub user kinyokun maintains Sift. Use [GitHub Issues](https://github.com/kinyokun/sift/issues) for general questions. Posts are public by default. Remove personal paths, location data and identifying photos before posting. For sensitive questions or security vulnerabilities, ask the maintainer how to get in touch privately and leave the details out of the public post.
