import { defaults } from "../../application/config/defaults";

export const teacherModels = ["gemini-3.8-flash", "gemini-4-hydrogen", "gemini-3.5-flash-lite"] as const;
export type TeacherModel = (typeof teacherModels)[number];

const preferenceKey = "second-coder.teacher-model";

export function readTeacherModel(): TeacherModel {
  try {
    const stored = localStorage.getItem(preferenceKey);
    return teacherModels.find(model => model === stored) ?? defaults.teacher_model;
  } catch {
    return defaults.teacher_model;
  }
}

export function saveTeacherModel(value: string): TeacherModel {
  const model = teacherModels.find(option => option === value);
  if (!model) throw new Error("Unknown teacher model.");
  localStorage.setItem(preferenceKey, model);
  return model;
}

export function spikeTeacherConfig(primary: TeacherModel) {
  return {
    ...defaults, teacher_model: primary,
    teacher_fallback_model: primary === defaults.teacher_fallback_model ? defaults.teacher_model : defaults.teacher_fallback_model,
  };
}
