"use client";

import { createContext } from "react";
import type { PageReferenceLookup } from "@/lib/pageReferenceTypes";

export const PageReferenceContext = createContext<PageReferenceLookup>(() => undefined);
