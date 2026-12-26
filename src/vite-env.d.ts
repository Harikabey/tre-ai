/// <reference types="vite/client" />

export {};

declare global {
  const __APP_VERSION__: string;

  interface ImportMetaEnv {
    readonly VITE_TREOS_BRIDGE_EXE_AVAILABLE?: string;
  }

  interface Window {
    electronAPI?: {
      runCommand: (command: string, cwd?: string) => Promise<{
        success: boolean;
        stdout: string;
        stderr: string;
        timedOut?: boolean;
        error?: string;
      }>;
      checkForUpdates: () => Promise<{
        updateAvailable: boolean;
        currentVersion: string;
        latestVersion?: string;
        downloadUrl?: string;
      }>;
      getLocalEngineStatus: () => Promise<{
        modelDownloaded: boolean;
        running: boolean;
        port: number | null;
      }>;
      downloadLocalModel: () => Promise<{
        modelDownloaded: boolean;
        running: boolean;
        port: number | null;
      }>;
      startLocalEngine: () => Promise<{ running: boolean; port: number }>;
      onLocalEngineProgress: (callback: (progress: {
        task: 'model' | 'runtime';
        downloadedBytes: number;
        totalBytes: number;
        percent: number | null;
      }) => void) => () => void;
    };
  }
}
