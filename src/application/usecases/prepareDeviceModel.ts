import type { DeviceModelPort } from "../ports/deviceModel";

export function prepareDeviceModel(device: DeviceModelPort): DeviceModelPort {
  return {
    state: () => device.state(),
    subscribe: listener => device.subscribe(listener),
    diagnostics: device.diagnostics,
    check: () => device.check(),
    requestDownload: () => device.requestDownload(),
  };
}
