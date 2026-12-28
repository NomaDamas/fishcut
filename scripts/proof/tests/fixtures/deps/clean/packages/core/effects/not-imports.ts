// import { useState } from "react";
/* import { main } from "../../../apps/server/main.ts"; */
const text = "import { useState } from 'react'";
const template = `import x from "react" ${"import y from 'react-dom'"}`;
const glob = "apps/**/*.ts";
const re = /["'`]import z from "react"/;
export const notImports = [text, template, glob, re];
