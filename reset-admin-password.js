
import dotenv from "dotenv";
import supabase from "./config/supabase.js";
import { createInterface } from "node:readline/promises";

dotenv.config();

const rl = createInterface({
    input: process.stdin,
    output: process.stdout
});

const ADMIN_USER_ID = "8dadbc16-d46b-4fa6-8114-c9856beaf6c9";

async function resetAdminPassword() {
    try {
        const password = await rl.question("Enter your new admin password: ");
        const confirmPassword = await rl.question("Confirm your new password: ");

        if (password.length < 12) {
            console.log("Password must contain at least 12 characters.");
            return;
        }

        if (password !== confirmPassword) {
            console.log("Passwords do not match.");
            return;
        }

        const { data, error } = await supabase.auth.admin.updateUserById(
            ADMIN_USER_ID,
            {
                password: password
            }
        );

        if (error) {
            throw error;
        }

        console.log("Administrator password reset successfully!");

    } catch (error) {
        console.error("Password reset failed:", error.message);
    } finally {
        rl.close();
    }
}

resetAdminPassword();
