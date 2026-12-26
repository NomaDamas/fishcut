import { useState } from "react";
import type { ReactNode } from "react";

export const lazy = () => import("react-dom/client");
export const bad = [useState, null as ReactNode];
