#!/usr/bin/env node
// Entrada do CLI. O código vive em src/ — aqui só despacha e repassa o exit code.
import { main } from "../src/cli.mjs";

process.exitCode = await main(process.argv.slice(2));
