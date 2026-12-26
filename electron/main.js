import electron from 'electron';
import electronUpdater from 'electron-updater';
import { exec, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';

const { app, BrowserWindow, desktopCapturer, ipcMain, Notification, screen } = electron;
const { autoUpdater } = electronUpdater;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GGUF_MODEL_URL = 'https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf?download=true';
const LOCAL_ENGINE_SETTINGS = 'tre-gguf-settings.json';

let localEngineProcess = null;
let localEnginePort = null;
let localEngineReady = false;
let localEngineStartPromise = null;

const getLocalEngineDirectory = () => path.join(app.getPath('userData'), 'tre-gguf');
const getLocalModelPath = () => path.join(getLocalEngineDirectory(), 'Qwen2.5-7B-Instruct-Q4_K_M.gguf');

const reportEngineProgress = (event, progress) => {
  if (event?.sender && !event.sender.isDestroyed()) {
    event.sender.send('local-engine-progress', progress);
  }
};

const downloadToFile = async (url, destination, event, task) => {
  const temporaryPath = `${destination}.part`;
  await mkdir(path.dirname(destination), { recursive: true });
  await rm(temporaryPath, { force: true });

  try {
    const response = await fetch(url, { redirect: 'follow' });
    if (!response.ok || !response.body) {
      throw new Error(`Dosya indirilemedi (HTTP ${response.status}).`);
    }

    const totalBytesHeader = response.headers.get('content-length');
    const totalBytes = totalBytesHeader ? Number.parseInt(totalBytesHeader, 10) : 0;
    let downloadedBytes = 0;
    let lastProgressAt = 0;
    const progressStream = new Transform({
      transform(chunk, _encoding, callback) {
        downloadedBytes += chunk.length;
        if (Date.now() - lastProgressAt >= 250) {
          reportEngineProgress(event, {
            task,
            downloadedBytes,
            totalBytes,
            percent: totalBytes > 0 ? Math.min(100, Math.floor(downloadedBytes * 100 / totalBytes)) : null,
          });
          lastProgressAt = Date.now();
        }
        callback(null, chunk);
      },
    });

    await pipeline(Readable.fromWeb(response.body), progressStream, createWriteStream(temporaryPath));
    if (downloadedBytes === 0) throw new Error('İndirilen dosya boş.');
    await rm(destination, { force: true });
    await rename(temporaryPath, destination);
    reportEngineProgress(event, { task, downloadedBytes, totalBytes, percent: 100 });
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
};

const findRuntimeExecutable = async (directory) => {
  const executableName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const entryPath = path.join(directory, entry.name);
    if (entry.isFile() && entry.name === executableName) return entryPath;
    if (entry.isDirectory()) {
      const nestedPath = await findRuntimeExecutable(entryPath);
      if (nestedPath) return nestedPath;
    }
  }
  return null;
};

const getRuntimeSpec = () => {
  const runtimeAssets = {
    'win32-x64': { release: 'b13721', asset: 'llama-b13721-bin-win-cpu-x64.zip' },
    'darwin-arm64': { release: 'b13721', asset: 'llama-b13721-bin-macos-arm64.tar.gz' },
    'darwin-x64': { release: 'b4514', asset: 'llama-b4514-bin-macos-x64.zip' },
    'linux-x64': { release: 'b13721', asset: 'llama-b13721-bin-ubuntu-x64.tar.gz' },
  };
  const spec = runtimeAssets[`${process.platform}-${process.arch}`];
  if (!spec) throw new Error(`Bu cihaz için llama-server paketi bulunamadı (${process.platform}/${process.arch}).`);
  return {
    ...spec,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${spec.release}/${spec.asset}`,
  };
};

const extractRuntimeArchive = async (archivePath, destination) => {
  await mkdir(destination, { recursive: true });
  const isZipArchive = archivePath.endsWith('.zip');
  const command = process.platform === 'win32' && isZipArchive
    ? 'powershell.exe'
    : isZipArchive ? 'unzip' : 'tar';
  const args = process.platform === 'win32' && isZipArchive
    ? [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Expand-Archive -LiteralPath $env:LLAMA_ARCHIVE -DestinationPath $env:LLAMA_DEST -Force',
    ]
    : isZipArchive
      ? ['-q', '-o', archivePath, '-d', destination]
      : ['-xzf', archivePath, '-C', destination];
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: {
        ...process.env,
        LLAMA_ARCHIVE: archivePath,
        LLAMA_DEST: destination,
      },
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`llama-server arşivi açılamadı (kod ${code ?? 'bilinmiyor'}).`));
    });
  });
};

const ensureRuntimeExecutable = async (event) => {
  const packagedRuntime = path.join(process.resourcesPath, 'llama-server');
  const developmentRuntime = path.join(__dirname, '..', 'resources', 'llama-server');
  const packagedExecutable = await findRuntimeExecutable(packagedRuntime);
  if (packagedExecutable) {
    if (process.platform !== 'win32') await chmod(packagedExecutable, 0o755);
    return packagedExecutable;
  }
  const developmentExecutable = await findRuntimeExecutable(developmentRuntime);
  if (developmentExecutable) {
    if (process.platform !== 'win32') await chmod(developmentExecutable, 0o755);
    return developmentExecutable;
  }

  const runtimeSpec = getRuntimeSpec();
  const runtimeDirectory = path.join(getLocalEngineDirectory(), `llama-${runtimeSpec.release}-${process.platform}-${process.arch}`);
  const cachedExecutable = await findRuntimeExecutable(runtimeDirectory);
  if (cachedExecutable) {
    if (process.platform !== 'win32') await chmod(cachedExecutable, 0o755);
    return cachedExecutable;
  }

  const archivePath = path.join(getLocalEngineDirectory(), runtimeSpec.asset);
  const extractionDirectory = `${runtimeDirectory}.extracting`;
  await rm(extractionDirectory, { recursive: true, force: true });
  try {
    await downloadToFile(runtimeSpec.url, archivePath, event, 'runtime');
    await extractRuntimeArchive(archivePath, extractionDirectory);
    const executablePath = await findRuntimeExecutable(extractionDirectory);
    if (!executablePath) throw new Error('İndirilen pakette llama-server bulunamadı.');
    await rm(runtimeDirectory, { recursive: true, force: true });
    await rename(extractionDirectory, runtimeDirectory);
    await rm(archivePath, { force: true });
    const finalExecutablePath = await findRuntimeExecutable(runtimeDirectory);
    if (!finalExecutablePath) throw new Error('llama-server kurulumu tamamlanamadı.');
    if (process.platform !== 'win32') await chmod(finalExecutablePath, 0o755);
    return finalExecutablePath;
  } catch (error) {
    await rm(extractionDirectory, { recursive: true, force: true });
    throw error;
  }
};

const isPortAvailable = (port) => new Promise((resolve) => {
  const server = net.createServer();
  server.once('error', () => resolve(false));
  server.listen(port, '127.0.0.1', () => {
    server.close(() => resolve(true));
  });
});

const findAvailableEnginePort = async () => {
  for (let port = 8080; port <= 8199; port += 1) {
    if (await isPortAvailable(port)) return port;
  }
  throw new Error('8080–8199 aralığında boş bir yerel motor portu bulunamadı.');
};

const startLocalEngine = async (event, persist = true) => {
  if (localEngineReady && localEnginePort) return { running: true, port: localEnginePort };
  if (localEngineStartPromise) return localEngineStartPromise;

  localEngineStartPromise = (async () => {
    const modelPath = getLocalModelPath();
    await access(modelPath);
    const executablePath = await ensureRuntimeExecutable(event);
    const port = await findAvailableEnginePort();
    const child = spawn(executablePath, [
      '-m', modelPath,
      '--port', String(port),
      '--host', '127.0.0.1',
      '-c', '4096',
      '--cors-allow-origin', app.isPackaged ? 'null' : 'http://localhost:5173',
    ], {
      cwd: path.dirname(executablePath),
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    localEngineProcess = child;
    localEnginePort = port;
    localEngineReady = false;
    let spawnError = null;
    child.stderr.on('data', (chunk) => console.error(`llama-server: ${chunk.toString().trim()}`));
    child.once('error', (error) => {
      spawnError = error;
      console.error('Yerel motor başlatılamadı:', error);
      if (localEngineProcess === child) {
        localEngineProcess = null;
        localEnginePort = null;
        localEngineReady = false;
      }
    });
    child.once('exit', () => {
      if (localEngineProcess === child) {
        localEngineProcess = null;
        localEnginePort = null;
        localEngineReady = false;
      }
    });

    try {
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        if (spawnError) throw spawnError;
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error('llama-server başlatılırken kapandı.');
        }
        try {
          const response = await fetch(`http://127.0.0.1:${port}/health`, {
            signal: AbortSignal.timeout(1_500),
          });
          if (response.ok) break;
        } catch {
          // The server may need time to load the model before its health endpoint responds.
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (Date.now() >= deadline) throw new Error('llama-server zamanında hazır olmadı.');
      localEngineReady = true;
      if (persist) {
        await writeFile(
          path.join(getLocalEngineDirectory(), LOCAL_ENGINE_SETTINGS),
          JSON.stringify({ enabled: true }),
        );
      }
      return { running: true, port };
    } catch (error) {
      child.kill();
      localEngineProcess = null;
      localEnginePort = null;
      localEngineReady = false;
      throw error;
    }
  })();

  try {
    return await localEngineStartPromise;
  } finally {
    localEngineStartPromise = null;
  }
};

const getLocalEngineStatus = async () => {
  const modelDownloaded = await stat(getLocalModelPath())
    .then((modelStat) => modelStat.isFile() && modelStat.size > 0)
    .catch(() => false);
  return {
    modelDownloaded,
    running: localEngineReady && Boolean(localEngineProcess && localEnginePort),
    port: localEnginePort,
  };
};

const showUpdateNotification = (body) => {
  if (!Notification.isSupported()) return;

  new Notification({ title: 'Tre', body }).show();
};

autoUpdater.on('update-available', () => {
  showUpdateNotification('Yeni sürüm mevcut, indiriliyor...');
});

autoUpdater.on('update-downloaded', () => {
  showUpdateNotification('Güncelleme hazır, yeniden başlatılıyor...');
  autoUpdater.quitAndInstall();
});

autoUpdater.on('error', (error) => {
  console.error('Electron güncellemesi kontrol edilemedi:', error);
});

const forbiddenCommandPatterns = [
  /\brm(?:\.exe)?\s+(?=[^\n]*(?:-[^\s]*r[^\s]*f|-[^\s]*f[^\s]*r|--recursive))[^\n]*\s\/(?:\s|\*|$)/i,
  /\bformat(?:\.exe)?(?:\s|$)/i,
  /\bdel\s+\/[a-z]*f[a-z]*\s+\/[a-z]*s[a-z]*\s+\/[a-z]*q[a-z]*\s+(?:[a-z]:\\|%systemdrive%)/i,
  /\brmdir\s+\/s\s+\/q\s+(?:[a-z]:\\|%systemdrive%)/i,
  /\bmkfs\b/i,
  /\bfdisk\b/i,
  /\bparted\b/i,
  /\bdiskpart\b/i,
  /\bcipher\s+\/w\b/i,
  /\b(?:shutdown|reboot)\b/i,
  /\breg\s+delete\b/i,
];

const isForbiddenCommand = (command) => {
  const normalized = command.trim();
  return forbiddenCommandPatterns.some((pattern) => pattern.test(normalized));
};

const isNewerVersion = (latest, current) => {
  const latestParts = latest.replace(/^v/, '').split('.').map((part) => Number.parseInt(part, 10));
  const currentParts = current.replace(/^v/, '').split('.').map((part) => Number.parseInt(part, 10));
  const length = Math.max(latestParts.length, currentParts.length);

  for (let index = 0; index < length; index += 1) {
    const latestPart = latestParts[index] ?? 0;
    const currentPart = currentParts[index] ?? 0;
    if (latestPart !== currentPart) return latestPart > currentPart;
  }
  return false;
};

const createWindow = () => {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 960,
    minHeight: 640,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  if (!app.isPackaged) {
    void mainWindow.loadURL('http://localhost:5173');
  } else {
    void mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'));
  }
};

ipcMain.handle('capture-screen', async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: screen.getPrimaryDisplay().size,
    });

    if (!sources.length) {
      throw new Error('Yakalanabilir ekran bulunamadı.');
    }

    return {
      success: true,
      base64: `data:image/png;base64,${sources[0].thumbnail.toPNG().toString('base64')}`,
    };
  } catch (error) {
    return {
      success: false,
      base64: null,
      error: error instanceof Error ? error.message : 'Ekran görüntüsü alınamadı.',
    };
  }
});

ipcMain.handle('show-notification', async (_event, payload) => {
  if (!Notification.isSupported) return false;

  const notification = new Notification({
    title: typeof payload?.title === 'string' ? payload.title : 'Tre',
    body: typeof payload?.body === 'string' ? payload.body : '25 dakikalık Pomodoro tamamlandı.',
  });
  notification.show();
  return true;
});

ipcMain.handle('get-local-engine-status', getLocalEngineStatus);

ipcMain.handle('download-local-model', async (event) => {
  try {
    const modelPath = getLocalModelPath();
    const existingModel = await stat(modelPath).catch(() => null);
    if (!existingModel?.isFile() || existingModel.size === 0) {
      await downloadToFile(GGUF_MODEL_URL, modelPath, event, 'model');
    }
    return getLocalEngineStatus();
  } catch (error) {
    console.error('GGUF modeli indirilemedi:', error);
    throw new Error('İndirme başarısız');
  }
});

ipcMain.handle('start-local-engine', async (event) => {
  try {
    return await startLocalEngine(event);
  } catch (error) {
    console.error('Yerel motor başlatılamadı:', error);
    throw new Error('Yerel motor başlatılamadı, tekrar deneyin');
  }
});

ipcMain.handle('run-command', async (_event, payload) => {
  try {
    if (!payload || typeof payload.command !== 'string') {
      return { success: false, stdout: '', stderr: '', error: 'Komut belirtilmedi.' };
    }

    const command = payload.command.trim();
    if (!command) {
      return { success: false, stdout: '', stderr: '', error: 'Komut belirtilmedi.' };
    }

    if (isForbiddenCommand(command)) {
      return {
        success: false,
        stdout: '',
        stderr: '',
        error: 'Bu komut güvenlik nedeniyle engellendi.',
      };
    }

    const cwd = typeof payload.cwd === 'string' && payload.cwd.trim()
      ? payload.cwd
      : process.cwd();

    return await new Promise((resolve) => {
      exec(command, { cwd, timeout: 120_000, shell: true, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error?.killed) {
          resolve({
            success: false,
            stdout: String(stdout),
            stderr: String(stderr),
            timedOut: true,
            error: 'Komut 120 saniye zaman aşımına uğradı ve sonlandırıldı.',
          });
          return;
        }

        if (error) {
          resolve({
            success: false,
            stdout: String(stdout),
            stderr: String(stderr),
            error: error.message,
          });
          return;
        }

        resolve({
          success: true,
          stdout: String(stdout),
          stderr: String(stderr),
        });
      });
    });
  } catch (error) {
    return {
      success: false,
      stdout: '',
      stderr: '',
      error: error instanceof Error ? error.message : 'Komut çalıştırılamadı.',
    };
  }
});

ipcMain.handle('check-for-updates', async () => {
  try {
    const response = await fetch('https://tre-ai-app.vercel.app/version.json', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Güncelleme bilgisi alınamadı (${response.status}).`);
    }

    const data = await response.json();
    if (!data || typeof data.version !== 'string') {
      throw new Error('Güncelleme bilgisi geçersiz.');
    }

    const currentVersion = app.getVersion();
    const updateAvailable = isNewerVersion(data.version, currentVersion);
    return {
      updateAvailable,
      currentVersion,
      latestVersion: data.version,
      downloadUrl: typeof data.downloadUrl === 'string'
        ? data.downloadUrl
        : 'https://github.com/Harikabey/tre-ai/releases/latest',
    };
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'Güncelleme kontrol edilemedi');
  }
});

app.whenReady().then(() => {
  createWindow();

  void readFile(path.join(getLocalEngineDirectory(), LOCAL_ENGINE_SETTINGS), 'utf8')
    .then((settings) => {
      const parsed = JSON.parse(settings);
      if (parsed.enabled === true) return startLocalEngine(undefined, false);
      return null;
    })
    .catch((error) => {
      if (error?.code !== 'ENOENT') {
        console.error('Yerel motor otomatik başlatılamadı:', error);
        showUpdateNotification('Yerel motor başlatılamadı, tekrar deneyin');
      }
    });

  if (app.isPackaged) {
    void autoUpdater.checkForUpdatesAndNotify().catch((error) => {
      console.error('Electron güncellemesi kontrol edilemedi:', error);
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  localEngineProcess?.kill();
});
