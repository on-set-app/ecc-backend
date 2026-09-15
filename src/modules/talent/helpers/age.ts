export type AgeBucket =
  | "under_18"
  | "18-24"
  | "25-34"
  | "35-44"
  | "45-54"
  | "55+";

export function ageFromDob(dob: Date, now: Date = new Date()): number {
  let age = now.getFullYear() - dob.getFullYear();
  const m = now.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) {
    age--;
  }
  return age;
}

export function ageBucketOf(age: number): AgeBucket {
  if (age < 18) return "under_18";
  if (age < 25) return "18-24";
  if (age < 35) return "25-34";
  if (age < 45) return "35-44";
  if (age < 55) return "45-54";
  return "55+";
}

export function isMinor(dob: Date, now: Date = new Date()): boolean {
  return ageFromDob(dob, now) < 18;
}
