// Folders that another service copies back to the cloud, which would defeat the purpose.
const SYNCED = [
  [/(^|[\\/])(google ?drive|my drive|mon drive|googledrive-[^\\/]*|drivefs)([\\/]|$)/i, 'Google Drive'],
  [/(^|[\\/])onedrive( ?-[^\\/]*|-[^\\/]*)?([\\/]|$)/i, 'OneDrive'],
  [/(^|[\\/])(icloud ?drive|icloudphotos|mobile documents|com~apple~clouddocs)([\\/]|$)/i, 'iCloud'],
  [/(^|[\\/])dropbox( \([^\\/]*\))?([\\/]|$)/i, 'Dropbox'],
];

export const syncedBy = (folder) => SYNCED.find(([re]) => re.test(folder))?.[1] ?? null;
