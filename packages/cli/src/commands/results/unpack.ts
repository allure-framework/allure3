import * as console from "node:console";
import * as fs from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { Command, Option } from "clipanion";
import { unzipSync } from "fflate";
import { green, red } from "yoctocolors";

export class ResultsUnpackCommand extends Command {
  static paths = [["results", "unpack"]];

  static usage = Command.Usage({
    description: "Extracts test results from .zip archives",
    category: "Allure Test Results",
    details: "This command extracts test results from .zip archives to the specified output directory",
    examples: [
      ["results unpack", "Extract test results from allure-results.zip to the default directory (./allure-results)"],
      [
        "results unpack results.zip",
        "Extract test results from results.zip to the default directory (./allure-results)",
      ],
      [
        "results unpack results1.zip results2.zip results3.zip",
        "Extract test results from multiple archives to the default directory",
      ],
      [
        "results unpack --output ./mydir results1.zip results2.zip results3.zip",
        "Extract test results from multiple archives to the specified directory (./mydir)",
      ],
    ],
  });

  output = Option.String("--output", "./allure-results", {
    description: "Output directory where the archives should be unarchived to (default: ./allure-results)",
  });

  archives = Option.Rest({
    name: "List of test results archives to extract separated by spaces. If no archives are provided, the command will extract allure-results.zip archive",
  });

  cwd = Option.String("--cwd", {
    description: "The working directory for the command to run (default: current working directory)",
  });

  async execute() {
    const cwd = await realpath(this.cwd ?? process.cwd());
    const outputDir = resolve(cwd, this.output);
    const archives = this.archives.length > 0 ? this.archives : ["allure-results.zip"];

    try {
      await fs.mkdir(outputDir, { recursive: true });
    } catch {
      // ignore
    }

    let successCount = 0;
    let failCount = 0;

    for (const archivePath of archives) {
      const resolvedPath = resolve(cwd, archivePath);

      try {
        await fs.access(resolvedPath, fs.constants.R_OK);
        await fs.access(outputDir, fs.constants.W_OK);

        console.log(`Extracting ${resolvedPath} to ${outputDir}`);

        try {
          const content = await fs.readFile(resolvedPath);
          const unzipped = unzipSync(new Uint8Array(content));

          for (const [filename, data] of Object.entries(unzipped)) {
            const destPath = join(outputDir, filename);
            await fs.mkdir(dirname(destPath), { recursive: true });
            await fs.writeFile(destPath, data);
          }

          console.log(green(`Successfully extracted ${basename(resolvedPath)}`));
          successCount++;
        } catch (err) {
          console.log(red(`Error extracting ${basename(resolvedPath)}: ${(err as Error).message}`));
          failCount++;
        }
      } catch (error) {
        console.log(red(`Error accessing archive ${resolvedPath}: ${(error as Error).message}`));
        failCount++;
      }
    }

    console.log(green(`Extraction complete. Successfully extracted ${successCount} archive(s).`));

    if (failCount > 0) {
      console.log(red(`Failed to extract ${failCount} archive(s).`));
      return;
    }
  }
}
