import { createConnection, type Socket } from "node:net";
import { env } from "../env";

export interface AntivirusScanner {
  scan(bytes: Uint8Array): Promise<void>;
}

export class AntivirusUnavailableError extends Error {
  constructor(message = "Antivirus scanning is unavailable.", options?: ErrorOptions) {
    super(message, options);
    this.name = "AntivirusUnavailableError";
  }
}

export class MalwareDetectedError extends Error {
  constructor() {
    super("The uploaded file was flagged by antivirus scanning.");
    this.name = "MalwareDetectedError";
  }
}

export class DisabledAntivirusScanner implements AntivirusScanner {
  async scan() {}
}

function write(socket: Socket, bytes: Uint8Array) {
  return new Promise<void>((resolve, reject) => {
    socket.write(bytes, (error?: Error | null) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function streamFrame(bytes: Uint8Array) {
  const frame = Buffer.allocUnsafe(4 + bytes.byteLength);
  frame.writeUInt32BE(bytes.byteLength, 0);
  frame.set(bytes, 4);
  return frame;
}

export class ClamAvScanner implements AntivirusScanner {
  constructor(
    private readonly host: string,
    private readonly port = 3310,
  ) {}

  async scan(bytes: Uint8Array) {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: this.host, port: this.port });
      let response = Buffer.alloc(0);
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (error) reject(error);
        else resolve();
      };

      socket.setTimeout(30_000, () => {
        finish(new AntivirusUnavailableError("Antivirus scanning timed out."));
      });
      socket.on("error", (error) => {
        finish(new AntivirusUnavailableError("Unable to reach the antivirus scanner.", { cause: error }));
      });
      socket.on("data", (chunk: Buffer) => {
        response = Buffer.concat([response, chunk]);
        if (response.byteLength > 1_024) {
          finish(new AntivirusUnavailableError("Antivirus scanner returned an invalid response."));
          return;
        }
        const terminator = response.indexOf(0);
        if (terminator < 0) return;
        const message = response.subarray(0, terminator).toString("utf8");
        if (message.endsWith("OK")) finish();
        else if (message.includes("FOUND")) finish(new MalwareDetectedError());
        else finish(new AntivirusUnavailableError("Antivirus scanner returned an invalid response."));
      });
      socket.on("connect", () => {
        void (async () => {
          try {
            await write(socket, Buffer.from("zINSTREAM\0"));
            const chunkSize = 64 * 1024;
            for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
              await write(socket, streamFrame(bytes.subarray(offset, offset + chunkSize)));
            }
            await write(socket, Buffer.alloc(4));
            socket.end();
          } catch (error) {
            finish(new AntivirusUnavailableError("Unable to send the file to the antivirus scanner.", {
              cause: error,
            }));
          }
        })();
      });
    });
  }
}

let scanner: AntivirusScanner | undefined;

export function getAntivirusScanner(): AntivirusScanner {
  scanner ??= env.CLAMAV_HOST
    ? new ClamAvScanner(env.CLAMAV_HOST, env.CLAMAV_PORT ?? 3310)
    : new DisabledAntivirusScanner();
  return scanner;
}
