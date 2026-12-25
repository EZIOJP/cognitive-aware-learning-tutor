import { LayoutTemplate } from "lucide-react";
import type { PluginDef } from "./types";
import { registerPlugin } from "./registry";
import { MathCanvasHostPage } from "../pages/MathCanvasHostPage";

export const StudyRoomPlugin: PluginDef = {
  id: "study-room",
  name: "MathCanvas Studio",
  description: "sharp-volta MathCanvas Studio with Xiaomi-OCR-0, SymPy, and Math Review Engine.",
  icon: LayoutTemplate,
  isCore: false,
  routes: [{ path: "study-room", element: <MathCanvasHostPage /> }],
  navItems: [{ to: "/study-room", label: "MathCanvas", icon: LayoutTemplate, end: true, category: "study" }],
};

registerPlugin(StudyRoomPlugin);
