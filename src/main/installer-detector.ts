import fs from 'node:fs';
import path from 'node:path';
import { t } from '../shared/i18n.ts';
import {
  type AdwareDetectionResult,
  detectAdwareSignals,
  detectInstallerFromBuffer,
} from '../shared/installer-logic.ts';

const DEFAULT_HEAD_BYTES = 2 * 1024 * 1024;
const DEFAULT_TAIL_BYTES = 1024 * 1024;

export interface DetectInstallerFileOptions {
  name?: string;
  packageId?: string;
  publisher?: string;
}

export type DetectInstallerFileResult =
  | {
      success: true;
      filePath: string;
      fileName: string;
      type: string;
      label: string;
      suggestedArgs: string;
      supportsInf: boolean;
      hint: string;
      matchedSignature: string | null;
      adwareWarning: AdwareDetectionResult;
      error?: undefined;
    }
  | {
      success: false;
      error: string;
      filePath?: undefined;
      fileName?: undefined;
      type?: undefined;
      label?: undefined;
      suggestedArgs?: undefined;
      supportsInf?: undefined;
      hint?: undefined;
      matchedSignature?: undefined;
      adwareWarning?: undefined;
    };

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

/**
 * Liest sicher den Anfang und das Ende einer Binaerdatei ohne Ausfuehrung,
 * um PE-Strings und Overlay-Metadaten (Inno, NSIS, WiX, InstallShield) auszulesen.
 */
async function readSafeBinarySample(
  filePath: string,
  headBytes = DEFAULT_HEAD_BYTES,
  tailBytes = DEFAULT_TAIL_BYTES
): Promise<Buffer> {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    const size = stat.size;
    if (size === 0) return Buffer.alloc(0);

    if (size <= headBytes + tailBytes) {
      const fullBuf = Buffer.allocUnsafe(size);
      const { bytesRead } = await fh.read(fullBuf, 0, size, 0);
      return fullBuf.subarray(0, bytesRead);
    }

    const headBuf = Buffer.allocUnsafe(headBytes);
    const tailBuf = Buffer.allocUnsafe(tailBytes);
    const headRes = await fh.read(headBuf, 0, headBytes, 0);
    const tailRes = await fh.read(tailBuf, 0, tailBytes, size - tailBytes);

    return Buffer.concat([
      headBuf.subarray(0, headRes.bytesRead),
      Buffer.from('\n'),
      tailBuf.subarray(0, tailRes.bytesRead),
    ]);
  } finally {
    await fh.close();
  }
}

/**
 * Analysiert eine lokale .exe/.msi-Setup-Datei ohne Ausfuehrung auf Installer-Typ und Adware-Warnsignale.
 */
export async function detectInstallerFile(
  filePath: string | undefined,
  { name = '', packageId = '', publisher = '' }: DetectInstallerFileOptions = {}
): Promise<DetectInstallerFileResult> {
  const cleanPath = String(filePath || '').trim();
  if (!cleanPath) {
    return { success: false, error: 'Keine Setup-Datei angegeben.' };
  }

  try {
    const stat = await fs.promises.stat(cleanPath);
    if (!stat.isFile()) {
      return { success: false, error: 'Der angegebene Pfad ist keine gültige Datei.' };
    }

    const fileName = path.basename(cleanPath);
    const ext = path.extname(fileName).toLowerCase();

    let sample: Buffer | null = null;
    if (ext === '.exe') {
      sample = await readSafeBinarySample(cleanPath);
    }

    const detection = detectInstallerFromBuffer(fileName, sample, { t });
    const adwareWarning = detectAdwareSignals({
      name,
      fileName,
      packageId,
      publisher,
      buffer: sample,
      t,
    });

    return {
      success: true,
      filePath: cleanPath,
      fileName,
      type: detection.type,
      label: detection.label,
      suggestedArgs: detection.suggestedArgs,
      supportsInf: detection.supportsInf,
      hint: detection.hint,
      matchedSignature: detection.matchedSignature,
      adwareWarning,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: getErrorMessage(err, 'Setup-Datei konnte nicht analysiert werden.'),
    };
  }
}
