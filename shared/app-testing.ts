export interface AppTestSettings {
  presentMonPath: string;
}

export interface AppTestStatus extends AppTestSettings {
  available: boolean;
}

export interface BackgroundAppProcess {
  pid: number;
  name: string | null;
}

export interface BackgroundAppRun {
  id: string;
  conversationId: string;
  executable: string;
  processes: BackgroundAppProcess[];
}
