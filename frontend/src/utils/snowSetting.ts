// Is the falling snow on? Remembered in this browser.
const SNOW_KEY = 'aether.snow';

export function readSnowSetting(): boolean {
  try {
    return window.localStorage.getItem(SNOW_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveSnowSetting(on: boolean) {
  try {
    window.localStorage.setItem(SNOW_KEY, on ? 'on' : 'off');
  } catch {
    // Storage can be blocked; the choice then lasts for this visit only.
  }
}
