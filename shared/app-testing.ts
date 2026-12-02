export interface AppTestSettings {
  deviceId: string;
  vmName: string;
  presentMonPath: string;
}

export interface AppTestDevice {
  id: string;
  name: string;
  connected: boolean;
}

export interface AppTestStatus extends AppTestSettings {
  devices: AppTestDevice[];
  viewerAvailable: boolean;
}
