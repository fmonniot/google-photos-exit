/**
 * What went wrong, in a way the rest of the app can act on:
 * no-browser, closed, signed-out, blocked, changed, offline, disk: stop everything.
 * network: worth another try. item: only this photo is affected.
 */
export class PhotosError extends Error {
  constructor(kind, message, detail = '') {
    super(message);
    this.name = 'PhotosError';
    this.kind = kind;
    this.detail = detail;
  }
}

export const MESSAGES = {
  'no-browser': 'This app needs Google Chrome or Microsoft Edge. Install one of them, then try again.',
  closed: 'The browser window was closed. Start again: the app continues where it stopped.',
  'signed-out': 'Google Photos is not signed in, or the sign-in has expired. Please sign in again.',
  blocked: 'Google asked for a pause. Wait until tomorrow, then start again: the app continues where it stopped.',
  changed: 'Google Photos answered in a way this app does not understand. Google has probably changed its website, and the app needs an update.',
  offline: 'The internet connection stopped working. Check it, then start again: the app continues where it stopped.',
};

export const stop = (kind, detail) => new PhotosError(kind, MESSAGES[kind], detail);
