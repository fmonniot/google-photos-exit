# Google Photos Exit

A desktop app for Mac, Windows and Linux that downloads your Google Photos into a folder on your own computer, so that you can free up your Google storage. It is made for people who don't want to think about how that works.

> **Experimental.** This version uses the Google Photos website, because Google offers apps no official way to read a whole library. It has been tested against a stand-in for that website, not yet against a real account. Google can change the site at any time, and could limit an account that downloads a lot. The version that uses Google Takeout instead is on the [`build-export-app`](https://github.com/fmonniot/google-photos-exit/tree/build-export-app) branch.

## What it does

1. It opens Google Photos in a separate browser window, where you sign in.
2. It downloads every photo and video, one at a time, sorted by year and month, with your albums. You can stop at any moment and continue later. Next time, it only downloads what is new.
3. When nothing is missing, it explains how to delete the photos from Google.

The app never deletes anything, never sees your Google password, and never sends your photos anywhere.

You need Google Chrome or Microsoft Edge on your computer. Every Windows computer has Edge. On Linux, the snap version of Chromium does not work, because it cannot use the app's folders.

## Install

The app is not signed with a paid developer certificate, so your computer warns you the first time:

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

- Photos are the files Google provides, unchanged. If Google says that the original is larger than what arrived, the app reports the photo as missing instead of keeping a smaller version.
- A live photo has its moving part next to it. A photo you edited in Google Photos is there twice, as the original and as `-edited`.
- Album folders point to the same photo on disk, so they take no extra space. Disks that can't do this (many USB sticks) get real copies.
- `Photo details (keep)` holds what Google knew about each photo, such as its description and place, and a fingerprint of each file. The app uses it to know what it already has. `last report.txt` ends with a technical part without names or places, which helps to find out why something does not work.

Not included: the Locked Folder, the bin, and photos in shared albums that belong to other people. If you edit a photo in Google Photos after it was downloaded, the new edit is not downloaded.

## How it works

- **Signing in** happens in an ordinary Chrome or Edge window with a profile of its own. Google [refuses sign-ins](https://support.google.com/accounts/answer/7675428) in browsers that are part of another app or controlled by one, so the app does not control this window and cannot see it. When you are done, it opens the same profile again under its control. "Sign out" deletes that profile.
- **Downloading** uses the requests the website makes itself, described by [Google-Photos-Toolkit](https://github.com/xob0t/Google-Photos-Toolkit) (MIT). They are in `src/core/shapes.js`. When a direct download does not work, the app uses the website's own Download command (Shift+D).
- **The app does not pretend to be a person.** It does not hide that the browser is controlled, it makes one request at a time with a pause in between, and it stops when Google asks it to slow down.

## Development

Node 24 or later, and Chrome.

```
npm install
npm start          # run the app
npm test           # downloading, against a stand-in for Google Photos
npm run test:ui    # drive the whole app against the same stand-in
npm run dist       # build an installer for this computer
```

`src/core` does the work and knows nothing about Electron, `src/worker.js` runs it in its own process, and `src/ui` is the window. To release, push a tag such as `v0.2.0`: GitHub builds the three installers and publishes them.
