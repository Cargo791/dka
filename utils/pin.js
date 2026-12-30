
import bcrypt from "bcryptjs";
import { randomInt } from "node:crypto";

// Generate a secure random 6-digit PIN
export const generatePin = () => {
  return randomInt(100000, 1000000).toString();
};

// Hash the student's PIN
export const hashPin = async (pin) => {
  return await bcrypt.hash(pin, 12);
};

// Verify the student's PIN
export const verifyPin = async (pin, hashedPin) => {
  return await bcrypt.compare(pin, hashedPin);
};
