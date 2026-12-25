import { Brain } from "lucide-react";
import type { PluginDef } from "./types";
import { registerPlugin } from "./registry";
import { MathCanvasHostPage } from "../pages/MathCanvasHostPage";
import { MathQuestionBankPage } from "../pages/math/MathQuestionBankPage";

export const MathTutorPlugin: PluginDef = {
  id: "math-tutor",
  name: "Math Tutor",
  description:
    "Unified sharp-volta MathCanvas Studio (Xiaomi-OCR-0, SymPy, Math Review Engine) + 57 Question Banks.",
  icon: Brain,
  isCore: false,
  routes: [
    { path: "math-tutor", element: <MathCanvasHostPage /> },
    { path: "math-tutor/bank", element: <MathQuestionBankPage /> },
  ],
  navItems: [{ to: "/math-tutor", label: "Math Tutor", icon: Brain, end: false, category: "study" }],
};

registerPlugin(MathTutorPlugin);
