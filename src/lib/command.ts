import { exec, execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface CommandResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runExecFile(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<CommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      env,
      cwd,
      windowsHide: true,
      maxBuffer: 1024 * 1024 * 10,
    });

    return {
      command: [file, ...args].join(" "),
      stdout: stdout.toString(),
      stderr: stderr.toString(),
      exitCode: 0,
    };
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
    };

    return {
      command: [file, ...args].join(" "),
      stdout: execError.stdout?.toString() ?? "",
      stderr: execError.stderr?.toString() ?? execError.message,
      exitCode: typeof execError.code === "number" ? execError.code : 1,
    };
  }
}

export async function runShellCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<CommandResult> {
  return await new Promise((resolve) => {
    exec(
      command,
      {
        env,
        cwd,
        windowsHide: true,
        maxBuffer: 1024 * 1024 * 10,
      },
      (error, stdout, stderr) => {
        const errorCode = (error as NodeJS.ErrnoException | null)?.code;
        const exitCode = typeof errorCode === "number" ? errorCode : error ? 1 : 0;

        resolve({
          command,
          stdout: stdout.toString(),
          stderr: stderr.toString() || error?.message || "",
          exitCode,
        });
      },
    );
  });
}
