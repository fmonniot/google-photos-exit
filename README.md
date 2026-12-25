# Google Photos Exit

A desktop app for Mac, Windows and Linux that moves your Google Photos into a folder on your own computer, so that you can free up your Google storage. It is made for people who don't want to think about zip files.

## What it does

1. It shows you how to ask Google for a copy of your photos, using Google Takeout.
2. It reads the files Google gives you and sorts the photos by year and month, with their dates and albums.
3. It checks every copy, tells you if anything is missing, and only then explains how to delete the photos from Google.

The app never deletes anything, never asks for your Google password, and never sends your photos anywhere.

## Install

Download the file for your computer from the [latest release](https://github.com/fmonniot/google-photos-exit/releases/latest). The app is not signed with a paid developer certificate, so your computer warns you the first time:

- **Mac:** open the app once and close the warning. Then go to System Settings, Privacy & Security, scroll down and click **Open Anyway**.
- **Windows:** click **More info**, then **Run anyway**.
- **Linux:** install the `.deb`, or make the `.AppImage` executable and open it.

## What you get

```
Google Photos/
  Photos by date/2019/2019-07/IMG_1234.jpg
  Albums/Summer holiday/IMG_1234.jpg
  Photo details (keep)/
```

- Photos are exactly the files Google provides. The app never changes their contents, only the date shown by your computer.
- Album folders point to the same photo on disk, so they take no extra space. Disks that can't do this (many USB sticks) get real copies.
- `Photo details (keep)` holds what Google knew about each photo, such as descriptions, people and places, and a fingerprint of each file. The app uses it to continue after an interruption, to add later exports without duplicates, and to check your photos again.
- Places and descriptions that you typed in Google Photos are kept there, and not written into the photos.

## Why Google Takeout

Checked in December 2026:

- The Google Photos Library API [stopped giving apps access to your whole library](https://developers.google.com/photos/support/release-notes) in 2025.
- The [Picker API](https://developers.google.com/photos/picker/guides/media-items) makes you select photos by hand, removes their location and re-encodes videos.
- The [Data Portability API](https://developers.google.com/data-portability/user-guide/scopes) does not cover Google Photos.

No Google API lets an app delete your photos either, so that last step is done by you, in Google Photos.

## Development

Node 24 or later.

```
npm install
npm start          # run the app
npm test           # sorting, copying and checking
npm run test:ui    # drive the whole app with a made-up export
npm run dist       # build an installer for this computer
```

`src/core` does the work and knows nothing about Electron, `src/worker.js` runs it in its own process, and `src/ui` is the window. To release, push a tag such as `v0.1.0`: GitHub builds the three installers and publishes them.
