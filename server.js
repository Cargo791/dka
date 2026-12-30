
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { rateLimit } from "express-rate-limit";
import supabase from "./config/supabase.js";
import { verifyPin, generatePin, hashPin } from "./utils/pin.js";

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

// =====================================
// 1. BACKEND HEALTH CHECK
// =====================================

app.get("/", (req, res) => {
    res.json({
        message: "Destiny Kids Academy Backend is running successfully!"
    });
});

// =====================================
// 2. DATABASE CONNECTION TEST
// =====================================

app.get("/api/test-db", async (req, res) => {
    console.log("DATABASE TEST ROUTE HIT");

    try {
        const { data, error } = await supabase
            .from("classes")
            .select("id, name")
            .limit(5);

        if (error) {
            console.error("SUPABASE ERROR:", error);

            return res.status(500).json({
               message: "Supabase query failed.",
error: error.message,
code: error.code
            });
        }

        return res.json({
            message: "Supabase connected successfully!",
            classes: data
        });

    } catch (error) {
        console.error("DATABASE ERROR:", error);

        return res.status(500).json({
            message: "Database test failed.",
            error: error.message
        });
    }
});
// =====================================
// 3. RESULT CHECK RATE LIMIT
// =====================================

const resultCheckLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        message: "Too many attempts. Please try again later."
    }
});

// =====================================
// 4. STUDENT RESULT CHECKING
// =====================================

app.post(
    "/api/results/check",
    resultCheckLimiter,
    async (req, res) => {

        try {

            const {
                admissionNumber,
                pin,
                session,
                term
            } = req.body;

            // Validate submitted information
            if (
                typeof admissionNumber !== "string" ||
                typeof pin !== "string" ||
                typeof session !== "string" ||
                typeof term !== "string" ||
                !admissionNumber.trim() ||
                !/^\d{6}$/.test(pin) ||
                !session.trim() ||
                !["First Term", "Second Term", "Third Term"].includes(term)
            ) {
                return res.status(400).json({
                    message: "Please provide valid result-checking details."
                });
            }

            // Find student
            const { data: student, error: studentError } = await supabase
                .from("students")
                .select("id, full_name, admission_number, result_pin_hash")
                .eq("admission_number", admissionNumber.trim())
                .maybeSingle();

            if (studentError) throw studentError;

            // Verify admission number and PIN
            if (!student || !student.result_pin_hash) {
                return res.status(401).json({
                    message: "Admission number or PIN is incorrect."
                });
            }

            const pinIsValid = await verifyPin(
                pin,
                student.result_pin_hash
            );

            if (!pinIsValid) {
                return res.status(401).json({
                    message: "Admission number or PIN is incorrect."
                });
            }

            // Find selected academic session
            const { data: academicSession, error: sessionError } =
                await supabase
                    .from("academic_sessions")
                    .select("id, name")
                    .eq("name", session.trim())
                    .maybeSingle();

            if (sessionError) throw sessionError;

            if (!academicSession) {
                return res.status(404).json({
                    message: "Selected academic session was not found."
                });
            }

            // Retrieve only published results
            // We will use the status value "published"
            // when an administrator releases results.

            const { data: results, error: resultsError } = await supabase
                .from("results")
                .select("id, subject_id, ca1, ca2, ca3, ca4, examination")
                .eq("student_id", student.id)
                .eq("session_id", academicSession.id)
                .eq("term", term)
                .eq("status", "published");

            if (resultsError) throw resultsError;

            if (!results || results.length === 0) {
                return res.status(404).json({
                    message: "No published result found for the selected session and term."
                });
            }

            // Retrieve subject names
            const subjectIds = [
                ...new Set(results.map(result => result.subject_id))
            ];

            const { data: subjects, error: subjectsError } = await supabase
                .from("subjects")
                .select("id, name")
                .in("id", subjectIds);

            if (subjectsError) throw subjectsError;

            const subjectMap = new Map(
                subjects.map(subject => [
                    String(subject.id),
                    subject.name
                ])
            );

            // Calculate student scores
            const formattedResults = results.map(result => {

                const ca1 = Number(result.ca1 ?? 0);
                const ca2 = Number(result.ca2 ?? 0);
                const ca3 = Number(result.ca3 ?? 0);
                const ca4 = Number(result.ca4 ?? 0);
                const examination = Number(result.examination ?? 0);

                const continuousAssessment =
                    ca1 + ca2 + ca3 + ca4;

                const total = continuousAssessment + examination;

                return {
                    subject: subjectMap.get(String(result.subject_id))
                        || "Unknown Subject",
                    ca1,
                    ca2,
                    ca3,
                    ca4,
                    continuousAssessment,
                    examination,
                    total
                };

            });

            // Send result to frontend
            res.status(200).json({
                message: "Result retrieved successfully.",
                student: {
                    fullName: student.full_name,
                    admissionNumber: student.admission_number
                },
                session: academicSession.name,
                term,
                results: formattedResults
            });

        } catch (error) {

            console.error("Result checking error:", error);

            res.status(500).json({
                message: "Unable to check result at the moment."
            });

        }

    }
);

// =====================================
// 5. ADMIN AUTHENTICATION VERIFICATION
// =====================================

app.get("/api/admin/verify", async (req, res) => {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Authentication token is required."
            });
        }

        const token = authHeader.split(" ")[1];

        // Verify the user's Supabase access token
        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        // Check the user's role in the profiles table
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Access denied. Administrators only."
            });
        }

        return res.status(200).json({
            message: "Administrator verified successfully.",
            role: profile.role
        });

    } catch (error) {
        console.error("Admin verification error:", error);

        return res.status(500).json({
            message: "Unable to verify administrator."
        });
    }
});

// =====================================
// 6. ADMIN STUDENT REGISTRATION
// =====================================

app.post("/api/admin/students", async (req, res) => {
    let newStudentId = null;

    try {
        // 1. Verify administrator login
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        // 2. Check administrator role
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Only administrators can register students."
            });
        }

        // 3. Collect student information
        const {
            full_name,
            admission_number,
            class_id,
            department,
            date_of_birth,
            gender,
            guardian_name,
            guardian_phone,
            address,
            subject_ids
        } = req.body;

        // 4. Validate required information
        if (
            typeof full_name !== "string" ||
            !full_name.trim() ||
            typeof admission_number !== "string" ||
            !admission_number.trim() ||
            !Number.isInteger(Number(class_id)) ||
            Number(class_id) <= 0 ||
            !["Male", "Female"].includes(gender)
        ) {
            return res.status(400).json({
                message: "Please provide valid student information."
            });
        }

        // Subject selection is compulsory
        if (
            !Array.isArray(subject_ids) ||
            subject_ids.length === 0 ||
            !subject_ids.every(id =>
                Number.isInteger(id) && id > 0
            ) ||
            new Set(subject_ids).size !== subject_ids.length
        ) {
            return res.status(400).json({
                message: "Please select at least one valid subject."
            });
        }

        if (
            department !== null &&
            department !== undefined &&
            !["Science", "Arts"].includes(department)
        ) {
            return res.status(400).json({
                message: "Invalid student department."
            });
        }

        if (
            date_of_birth &&
            !/^\d{4}-\d{2}-\d{2}$/.test(date_of_birth)
        ) {
            return res.status(400).json({
                message: "Please provide a valid date of birth."
            });
        }

        // 5. Confirm the selected class exists
        const { data: schoolClass, error: classError } = await supabase
            .from("classes")
            .select("id, name")
            .eq("id", Number(class_id))
            .single();

        if (classError || !schoolClass) {
            return res.status(400).json({
                message: "The selected class does not exist."
            });
        }

        // 6. Validate department against the selected class
        if (
            ["SS1A", "SS2A"].includes(schoolClass.name) &&
            department !== "Science"
        ) {
            return res.status(400).json({
                message: "Please select the Science department."
            });
        }

        if (
            ["SS1B", "SS2B"].includes(schoolClass.name) &&
            department !== "Arts"
        ) {
            return res.status(400).json({
                message: "Please select the Arts department."
            });
        }

        // 7. Check that selected subjects belong to this class
        const { data: eligibleSubjects, error: eligibleError } =
            await supabase
                .from("class_subjects")
                .select("subject_id")
                .eq("class_id", Number(class_id))
                .in("subject_id", subject_ids);

        if (eligibleError) throw eligibleError;

        if (
            !eligibleSubjects ||
            eligibleSubjects.length !== subject_ids.length
        ) {
            return res.status(400).json({
                message: "One or more selected subjects are not available for this class."
            });
        }

        // 8. Generate and hash student result PIN
        const studentPin = generatePin();
        const hashedPin = await hashPin(studentPin);

        // 9. Register student
        const { data: student, error: insertError } = await supabase
            .from("students")
            .insert({
                full_name: full_name.trim(),
                admission_number: admission_number.trim(),
                class_id: Number(class_id),
                department: department || null,
                date_of_birth: date_of_birth || null,
                gender,
                guardian_name: guardian_name?.trim() || null,
                guardian_phone: guardian_phone?.trim() || null,
                address: address?.trim() || null,
                result_pin_hash: hashedPin,
                result_pin_updated_at: new Date().toISOString()
            })
            .select("id, full_name, admission_number, class_id, department")
            .single();

        if (insertError) throw insertError;

        newStudentId = student.id;

        // 10. Save selected subjects for this student
        const studentSubjects = subject_ids.map(subjectId => ({
            student_id: student.id,
            subject_id: subjectId
        }));

        const { error: subjectsError } = await supabase
            .from("student_subjects")
            .insert(studentSubjects);

        if (subjectsError) throw subjectsError;

        // 11. Return registration details and PIN
        return res.status(201).json({
            message: "Student registered successfully.",
            student,
            resultPin: studentPin,
            selectedSubjects: subject_ids.length
        });

    } catch (error) {
        console.error("Student registration error:", error);

        // Remove the newly created student if saving subjects failed
        if (newStudentId !== null) {
            const { error: cleanupError } = await supabase
                .from("students")
                .delete()
                .eq("id", newStudentId);

            if (cleanupError) {
                console.error("Student cleanup error:", cleanupError);
            }
        }

        if (error.code === "23505") {
            return res.status(409).json({
                message: "This admission number already exists."
            });
        }

        if (error.code === "23503") {
            return res.status(400).json({
                message: "A selected class, student or subject does not exist."
            });
        }

        return res.status(500).json({
            message: "Unable to register student at the moment."
        });
    }
});

 // =====================================
 // CLASSES ADMINISTRATOR SECURITY
 // =====================================

app.use("/api/admin/classes", async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Administrator access required."
            });
        }

        next();

    } catch (error) {
        console.error("CLASSES AUTHENTICATION ERROR:", error);

        return res.status(500).json({
            message: "Unable to verify administrator access."
        });
    }
});

// =====================================
// 7. GET CLASSES FOR ADMIN
// =====================================

app.get("/api/admin/classes", async (req, res) => {
    console.log("CLASSES ROUTE HIT");
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Administrator access required."
            });
        }

        const { data: classes, error } = await supabase
            .from("classes")
            .select("id, name")
            .order("id");

        if (error) throw error;

        res.json({ classes });

    } catch (error) {
    console.error("LOAD CLASSES ERROR:", error);

    return res.status(500).json({
        message: "Unable to load classes.",
        error: error.message
    });
}
});

// =====================================
// GET ALL STUDENTS FOR ADMIN
// =====================================

app.get("/api/admin/students", async (req, res) => {
    try {
        // 1. Verify administrator login
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        // 2. Check administrator role
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Administrator access required."
            });
        }

        // 3. Retrieve students and their class names
        const { data: students, error: studentsError } = await supabase
            .from("students")
            .select(`
                id,
                full_name,
                admission_number,
                class_id,
                department,
                date_of_birth,
                gender,
                guardian_name,
                guardian_phone,
                address,
                created_at,
                classes (
                    id,
                    name
                )
            `)
            .order("id", { ascending: false });

        if (studentsError) throw studentsError;

        // 4. Return student records
        return res.json({
            message: "Students loaded successfully.",
            students
        });

    } catch (error) {
        console.error("LOAD STUDENTS ERROR:", error);

        return res.status(500).json({
            message: "Unable to load students."
        });
    }
});

// =====================================
// UPDATE STUDENT INFORMATION
// =====================================

app.put("/api/admin/students/:id", async (req, res) => {
    try {
        // 1. Verify administrator login
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        // 2. Check administrator role
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Administrator access required."
            });
        }

        // 3. Get student ID
        const studentId = Number(req.params.id);

        if (!Number.isInteger(studentId) || studentId <= 0) {
            return res.status(400).json({
                message: "Invalid student ID."
            });
        }

        // 4. Collect updated information
       const {
    full_name,
    admission_number,
    class_id,
    department,
    date_of_birth,
    gender,
    guardian_name,
    guardian_phone,
    address
} = req.body;

        // 5. Validate information
        if (
            typeof full_name !== "string" ||
            !full_name.trim() ||
            typeof admission_number !== "string" ||
            !admission_number.trim() ||
            !Number.isInteger(Number(class_id)) ||
            Number(class_id) <= 0 ||
            !["Male", "Female"].includes(gender) ||
(department !== null && department !== undefined &&
!["Science", "Arts", "Commercial"].includes(department))
            
        ) {
            return res.status(400).json({
                message: "Please provide valid student information."
            });
        }

        if (
            date_of_birth &&
            (
                typeof date_of_birth !== "string" ||
                !/^\d{4}-\d{2}-\d{2}$/.test(date_of_birth)
            )
        ) {
            return res.status(400).json({
                message: "Please provide a valid date of birth."
            });
        }

        // 6. Update student information
        const { data: student, error: updateError } = await supabase
            .from("students")
            .update({
                full_name: full_name.trim(),
                admission_number: admission_number.trim(),
               class_id: Number(class_id),
department: department || null,
date_of_birth: date_of_birth || null,
                gender,
                guardian_name: guardian_name?.trim() || null,
                guardian_phone: guardian_phone?.trim() || null,
                address: address?.trim() || null
            })
            .eq("id", studentId)
           .select("id, full_name, admission_number, class_id, department")
            .maybeSingle();

        if (updateError) throw updateError;

        if (!student) {
            return res.status(404).json({
                message: "Student not found."
            });
        }

        return res.json({
            message: "Student information updated successfully.",
            student
        });

    } catch (error) {
        console.error("UPDATE STUDENT ERROR:", error);

        if (error.code === "23505") {
            return res.status(409).json({
                message: "This admission number already exists."
            });
        }

        if (error.code === "23503") {
            return res.status(400).json({
                message: "The selected class does not exist."
            });
        }

        return res.status(500).json({
            message: "Unable to update student information."
        });
    }
});
// RESET STUDENT RESULT PIN
app.post("/api/admin/students/:id/reset-pin", async (req, res) => {
    try {

        // 1. Verify administrator login
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        // 2. Check administrator role
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Administrator access required."
            });
        }

        // 3. Validate student ID
        const studentId = Number(req.params.id);

        if (!Number.isInteger(studentId) || studentId <= 0) {
            return res.status(400).json({
                message: "Invalid student ID."
            });
        }

        // 4. Check that student exists
        const { data: student, error: studentError } = await supabase
            .from("students")
            .select("id, full_name, admission_number")
            .eq("id", studentId)
            .maybeSingle();

        if (studentError) throw studentError;

        if (!student) {
            return res.status(404).json({
                message: "Student not found."
            });
        }

        // 5. Generate a new PIN
        const newPin = generatePin();

        // 6. Hash the new PIN
        const hashedPin = await hashPin(newPin);

        // 7. Save the new hashed PIN
        const { error: updateError } = await supabase
            .from("students")
            .update({
                result_pin_hash: hashedPin,
                result_pin_updated_at: new Date().toISOString()
            })
            .eq("id", studentId);

        if (updateError) throw updateError;

        // 8. Return the new PIN once
        return res.json({
            message: "Student PIN reset successfully.",
            student: {
                id: student.id,
                full_name: student.full_name,
                admission_number: student.admission_number
            },
            newPin
        });

    } catch (error) {

        console.error("RESET STUDENT PIN ERROR:", error);

        return res.status(500).json({
            message: "Unable to reset student PIN."
        });

    }
});
// ===============================
// ADD NEW SUBJECT
// ===============================

app.post("/api/admin/subjects", async (req, res) => {
    try {
        const { name } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({
                message: "Subject name is required"
            });
        }

        const { data, error } = await supabase
            .from("subjects")
            .insert([
                { name: name.trim() }
            ])
            .select()
            .single();

        if (error) {
            return res.status(400).json({
                message: error.message
            });
        }

        res.status(201).json({
            message: "Subject added successfully",
            subject: data
        });

    } catch (error) {
        console.error("ADD SUBJECT ERROR:", error);

        res.status(500).json({
            message: "Server error while adding subject"
        });
    }
});


// ===============================
// GET ALL SUBJECTS
// ===============================

app.get("/api/admin/subjects", async (req, res) => {
    try {
        const { data, error } = await supabase
            .from("subjects")
            .select("*")
            .order("name", { ascending: true });

        if (error) {
            return res.status(400).json({
                message: error.message
            });
        }

        res.status(200).json({
            message: "Subjects fetched successfully",
            subjects: data
        });

    } catch (error) {
        console.error("FETCH SUBJECTS ERROR:", error);

        res.status(500).json({
            message: "Server error while fetching subjects"
        });
    }
});
// ===============================
// DELETE SUBJECT
// ===============================

app.delete("/api/admin/subjects/:id", async (req, res) => {
    try {
        const { id } = req.params;

        const { data, error } = await supabase
            .from("subjects")
            .delete()
            .eq("id", id)
            .select()
            .single();

        if (error) {
            return res.status(400).json({
                message: error.message
            });
        }

        res.status(200).json({
            message: "Subject deleted successfully",
            subject: data
        });

    } catch (error) {
        console.error("DELETE SUBJECT ERROR:", error);

        res.status(500).json({
            message: "Server error while deleting subject"
        });
    }
});
// ===============================
// UPDATE SUBJECT
// ===============================

app.put("/api/admin/subjects/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { name } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({
                message: "Subject name is required"
            });
        }

        const { data, error } = await supabase
            .from("subjects")
            .update({ name: name.trim() })
            .eq("id", id)
            .select()
            .single();

        if (error) {
            return res.status(400).json({
                message: error.message
            });
        }

        res.status(200).json({
            message: "Subject updated successfully",
            subject: data
        });

    } catch (error) {
        console.error("UPDATE SUBJECT ERROR:", error);

        res.status(500).json({
            message: "Server error while updating subject"
        });
    }
});

// ===============================
// CLASSES MANAGEMENT
// ===============================

// ADD A CLASS
app.post("/api/admin/classes", async (req, res) => {
    try {
        const { name } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({ message: "Class name is required" });
        }

        const { data, error } = await supabase
            .from("classes")
            .insert([{ name: name.trim() }])
            .select()
            .single();

        if (error) {
            return res.status(400).json({ message: error.message });
        }

        res.status(201).json({
            message: "Class added successfully",
            class: data
        });

    } catch (error) {
        console.error("ADD CLASS ERROR:", error);
        res.status(500).json({ message: "Server error while adding class" });
    }
});

// EDIT A CLASS
app.put("/api/admin/classes/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { name } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({ message: "Class name is required" });
        }

        const { data, error } = await supabase
            .from("classes")
            .update({ name: name.trim() })
            .eq("id", id)
            .select()
            .single();

        if (error) {
            return res.status(400).json({ message: error.message });
        }

        res.status(200).json({
            message: "Class updated successfully",
            class: data
        });

    } catch (error) {
        console.error("UPDATE CLASS ERROR:", error);
        res.status(500).json({ message: "Server error while updating class" });
    }
});

// DELETE A CLASS
app.delete("/api/admin/classes/:id", async (req, res) => {
    try {
        const { id } = req.params;

        const { data, error } = await supabase
            .from("classes")
            .delete()
            .eq("id", id)
            .select()
            .single();

        if (error) {
            return res.status(400).json({ message: error.message });
        }

        res.status(200).json({
            message: "Class deleted successfully",
            class: data
        });

    } catch (error) {
        console.error("DELETE CLASS ERROR:", error);
        res.status(500).json({ message: "Server error while deleting class" });
    }
});

// GET SUBJECTS AVAILABLE FOR A SELECTED CLASS
app.get("/api/admin/classes/:id/subjects", async (req, res) => {
    try {
        // 1. Verify administrator login
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        // 2. Verify administrator role
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Administrator access required."
            });
        }

        // 3. Validate class ID
        const classId = Number(req.params.id);

        if (!Number.isInteger(classId) || classId <= 0) {
            return res.status(400).json({
                message: "Invalid class ID."
            });
        }

        // 4. Load subjects assigned to this class
        const { data, error } = await supabase
            .from("class_subjects")
            .select(`
                subject_id,
                subjects (
                    id,
                    name
                )
            `)
            .eq("class_id", classId);

        if (error) throw error;

        // 5. Return eligible subjects
        const subjects = data
            .filter(item => item.subjects)
            .map(item => ({
                id: item.subjects.id,
                name: item.subjects.name
            }))
            .sort((a, b) => a.name.localeCompare(b.name));

        return res.json({ subjects });

    } catch (error) {
        console.error("CLASS SUBJECTS ERROR:", error);

        return res.status(500).json({
            message: "Unable to load subjects for this class."
        });
    }
});
// GET SUBJECTS ASSIGNED TO A STUDENT
app.get("/api/admin/students/:id/subjects", async (req, res) => {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({ message: "Administrator login required." });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({ message: "Invalid login session." });
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({ message: "Administrator access required." });
        }

        const studentId = Number(req.params.id);

        if (!Number.isInteger(studentId) || studentId <= 0) {
            return res.status(400).json({ message: "Invalid student ID." });
        }

        const { data: student, error: studentError } = await supabase
            .from("students")
            .select("id, class_id")
            .eq("id", studentId)
            .maybeSingle();

        if (studentError) throw studentError;

        if (!student) {
            return res.status(404).json({ message: "Student not found." });
        }

        const { data: available, error: availableError } = await supabase
            .from("class_subjects")
            .select("subjects(id, name)")
            .eq("class_id", student.class_id);

        if (availableError) throw availableError;

        const { data: selected, error: selectedError } = await supabase
            .from("student_subjects")
            .select("subject_id")
            .eq("student_id", studentId);

        if (selectedError) throw selectedError;

        return res.json({
            subjects: available
                .filter(item => item.subjects)
                .map(item => ({
                    id: item.subjects.id,
                    name: item.subjects.name,
                    selected: selected.some(
                        item2 => item2.subject_id === item.subjects.id
                    )
                }))
                .sort((a, b) => a.name.localeCompare(b.name))
        });

    } catch (error) {
        console.error("STUDENT SUBJECTS ERROR:", error);

        return res.status(500).json({
            message: "Unable to load student subjects."
        });
    }
});


// UPDATE SUBJECTS ASSIGNED TO A STUDENT
app.put("/api/admin/students/:id/subjects", async (req, res) => {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({ message: "Administrator login required." });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({ message: "Invalid login session." });
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({ message: "Administrator access required." });
        }

        const studentId = Number(req.params.id);
        const subjectIds = req.body.subject_ids;

        if (!Number.isInteger(studentId) || studentId <= 0) {
            return res.status(400).json({ message: "Invalid student ID." });
        }

        if (
            !Array.isArray(subjectIds) ||
            subjectIds.length === 0 ||
            !subjectIds.every(id => Number.isInteger(id) && id > 0) ||
            new Set(subjectIds).size !== subjectIds.length
        ) {
            return res.status(400).json({
                message: "Select at least one subject. Duplicate or invalid subjects are not allowed."
            });
        }

        const { data: student, error: studentError } = await supabase
            .from("students")
            .select("id, class_id")
            .eq("id", studentId)
            .maybeSingle();

        if (studentError) throw studentError;

        if (!student) {
            return res.status(404).json({ message: "Student not found." });
        }

        // Confirm every selected subject belongs to the student's class
        const { data: eligible, error: eligibleError } = await supabase
            .from("class_subjects")
            .select("subject_id")
            .eq("class_id", student.class_id);

        if (eligibleError) throw eligibleError;

        const eligibleIds = eligible.map(item => item.subject_id);

        if (!subjectIds.every(id => eligibleIds.includes(id))) {
            return res.status(400).json({
                message: "One or more selected subjects are not available for this class."
            });
        }

        // Keep the old selections in case saving the new ones fails
        const { data: oldSubjects, error: oldError } = await supabase
            .from("student_subjects")
            .select("subject_id")
            .eq("student_id", studentId);

        if (oldError) throw oldError;

        const { error: deleteError } = await supabase
            .from("student_subjects")
            .delete()
            .eq("student_id", studentId);

        if (deleteError) throw deleteError;

        const newRecords = subjectIds.map(subjectId => ({
            student_id: studentId,
            subject_id: subjectId
        }));

        const { error: insertError } = await supabase
            .from("student_subjects")
            .insert(newRecords);

        if (insertError) {
            // Restore previous selections if the new save fails
            if (oldSubjects && oldSubjects.length > 0) {
                await supabase
                    .from("student_subjects")
                    .insert(
                        oldSubjects.map(item => ({
                            student_id: studentId,
                            subject_id: item.subject_id
                        }))
                    );
            }

            throw insertError;
        }

        return res.json({
            message: "Student subjects updated successfully.",
            selectedSubjects: subjectIds.length
        });

    } catch (error) {
        console.error("UPDATE STUDENT SUBJECTS ERROR:", error);

        return res.status(500).json({
            message: "Unable to update student subjects."
        });
    }
});
// ==========================================
// ACADEMIC SESSION MANAGEMENT
// ==========================================

// ==========================================
// ACADEMIC SESSION MANAGEMENT
// ==========================================

// Reusable administrator authentication
async function verifyAdminAccess(req, res, next) {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "Administrator login required."
            });
        }

        const token = authHeader.split(" ")[1];

        const { data: { user }, error: authError } =
            await supabase.auth.getUser(token);

        if (authError || !user) {
            return res.status(401).json({
                message: "Invalid or expired login session."
            });
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("role")
            .eq("user_id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "admin") {
            return res.status(403).json({
                message: "Administrator access required."
            });
        }

        next();

    } catch (error) {
        console.error("SESSION AUTHENTICATION ERROR:", error);

        return res.status(500).json({
            message: "Unable to verify administrator access."
        });
    }
}


// GET ALL ACADEMIC SESSIONS
app.get("/api/admin/sessions", verifyAdminAccess, async (req, res) => {
    try {
        const { data, error } = await supabase
            .from("academic_sessions")
            .select("*")
            .order("id", { ascending: false });

        if (error) throw error;

        return res.json({ sessions: data });

    } catch (error) {
        console.error("GET SESSIONS ERROR:", error);

        return res.status(500).json({
            message: "Failed to load academic sessions."
        });
    }
});


// CREATE ACADEMIC SESSION
app.post("/api/admin/sessions", verifyAdminAccess, async (req, res) => {
    try {
        const name = String(req.body.name || "").trim();

        if (!/^\d{4}\/\d{4}$/.test(name)) {
            return res.status(400).json({
                message: "Use the academic session format 2026/2027."
            });
        }

        const years = name.split("/").map(Number);

        if (years[1] !== years[0] + 1) {
            return res.status(400).json({
                message: "The academic session years must be consecutive."
            });
        }

        const { data, error } = await supabase
            .from("academic_sessions")
            .insert([{ name, is_current: false }])
            .select()
            .single();

        if (error) {
            if (error.code === "23505") {
                return res.status(409).json({
                    message: "This academic session already exists."
                });
            }

            throw error;
        }

        return res.status(201).json({
            message: "Academic session created successfully.",
            session: data
        });

    } catch (error) {
        console.error("CREATE SESSION ERROR:", error);

        return res.status(500).json({
            message: "Failed to create academic session."
        });
    }
});


// SET CURRENT ACADEMIC SESSION
app.put("/api/admin/sessions/:id/current", verifyAdminAccess, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);

        if (!Number.isInteger(sessionId) || sessionId <= 0) {
            return res.status(400).json({
                message: "Invalid academic session ID."
            });
        }

        const { data: selectedSession, error: findError } = await supabase
            .from("academic_sessions")
            .select("id")
            .eq("id", sessionId)
            .maybeSingle();

        if (findError) throw findError;

        if (!selectedSession) {
            return res.status(404).json({
                message: "Academic session not found."
            });
        }

        const { error: resetError } = await supabase
            .from("academic_sessions")
            .update({ is_current: false })
            .eq("is_current", true);

        if (resetError) throw resetError;

        const { data, error } = await supabase
            .from("academic_sessions")
            .update({ is_current: true })
            .eq("id", sessionId)
            .select()
            .single();

        if (error) throw error;

        return res.json({
            message: "Current academic session updated successfully.",
            session: data
        });

    } catch (error) {
        console.error("SET CURRENT SESSION ERROR:", error);

        return res.status(500).json({
            message: "Failed to update current academic session."
        });
    }
});

// ==========================================
// ACADEMIC TERM MANAGEMENT
// ==========================================

// GET TERMS FOR AN ACADEMIC SESSION
app.get("/api/admin/sessions/:sessionId/terms", verifyAdminAccess, async (req, res) => {
    try {
        const sessionId = Number(req.params.sessionId);

        if (!Number.isInteger(sessionId) || sessionId <= 0) {
            return res.status(400).json({
                message: "Invalid academic session ID."
            });
        }

        const { data: session, error: sessionError } = await supabase
            .from("academic_sessions")
            .select("id, name")
            .eq("id", sessionId)
            .maybeSingle();

        if (sessionError) throw sessionError;

        if (!session) {
            return res.status(404).json({
                message: "Academic session not found."
            });
        }

        const termNames = [
            "First Term",
            "Second Term",
            "Third Term"
        ];

        const termsToCreate = termNames.map(name => ({
            session_id: sessionId,
            name,
            is_current: false
        }));

        const { error: insertError } = await supabase
            .from("academic_terms")
            .upsert(termsToCreate, {
                onConflict: "session_id,name",
                ignoreDuplicates: true
            });

        if (insertError) throw insertError;

        const { data: terms, error } = await supabase
            .from("academic_terms")
            .select("*")
            .eq("session_id", sessionId)
            .order("id", { ascending: true });

        if (error) throw error;

        return res.json({
            session,
            terms
        });

    } catch (error) {
        console.error("GET ACADEMIC TERMS ERROR:", error);

        return res.status(500).json({
            message: "Failed to load academic terms."
        });
    }
});


// SET CURRENT TERM
app.put("/api/admin/sessions/:sessionId/terms/:termId/current", verifyAdminAccess, async (req, res) => {
    try {
        const sessionId = Number(req.params.sessionId);
        const termId = Number(req.params.termId);

        if (
            !Number.isInteger(sessionId) ||
            sessionId <= 0 ||
            !Number.isInteger(termId) ||
            termId <= 0
        ) {
            return res.status(400).json({
                message: "Invalid session or term ID."
            });
        }

        const { data: selectedTerm, error: findError } = await supabase
            .from("academic_terms")
            .select("id, name, session_id")
            .eq("id", termId)
            .eq("session_id", sessionId)
            .maybeSingle();

        if (findError) throw findError;

        if (!selectedTerm) {
            return res.status(404).json({
                message: "Term not found in this academic session."
            });
        }

        const { error: resetError } = await supabase
            .from("academic_terms")
            .update({ is_current: false })
            .eq("session_id", sessionId)
            .eq("is_current", true);

        if (resetError) throw resetError;

        const { data, error } = await supabase
            .from("academic_terms")
            .update({ is_current: true })
            .eq("id", termId)
            .eq("session_id", sessionId)
            .select()
            .single();

        if (error) throw error;

        return res.json({
            message: selectedTerm.name + " activated successfully.",
            term: data
        });

    } catch (error) {
        console.error("SET CURRENT TERM ERROR:", error);

        return res.status(500).json({
            message: "Failed to activate academic term."
        });
    }
});

// ==========================================
// RESULTS MANAGEMENT - LOAD SCORE SHEET
// ==========================================

app.get("/api/admin/results/score-sheet", verifyAdminAccess, async (req, res) => {
    try {
        const classId = Number(req.query.classId);
        const subjectId = Number(req.query.subjectId);
        const sessionId = Number(req.query.sessionId);
        const term = String(req.query.term || "");

        if (
            !Number.isInteger(classId) || classId <= 0 ||
            !Number.isInteger(subjectId) || subjectId <= 0 ||
            !Number.isInteger(sessionId) || sessionId <= 0 ||
            !["First Term", "Second Term", "Third Term"].includes(term)
        ) {
            return res.status(400).json({
                message: "Please provide valid class, subject, session and term."
            });
        }

        // Confirm that the subject belongs to the selected class
        const { data: classSubject, error: classSubjectError } =
            await supabase
                .from("class_subjects")
                .select("subject_id")
                .eq("class_id", classId)
                .eq("subject_id", subjectId)
                .maybeSingle();

        if (classSubjectError) throw classSubjectError;

        if (!classSubject) {
            return res.status(400).json({
                message: "This subject is not assigned to the selected class."
            });
        }

        // Get students in the selected class
        const { data: students, error: studentsError } = await supabase
            .from("students")
            .select("id, full_name, admission_number")
            .eq("class_id", classId)
            .order("full_name", { ascending: true });

        if (studentsError) throw studentsError;

        if (!students || students.length === 0) {
            return res.json({ students: [] });
        }

        const studentIds = students.map(student => student.id);

        // Get students who selected this subject
        const { data: selectedStudents, error: selectionError } =
            await supabase
                .from("student_subjects")
                .select("student_id")
                .eq("subject_id", subjectId)
                .in("student_id", studentIds);

        if (selectionError) throw selectionError;

        const selectedIds = new Set(
            selectedStudents.map(item => String(item.student_id))
        );

        const eligibleStudents = students.filter(student =>
            selectedIds.has(String(student.id))
        );

        if (eligibleStudents.length === 0) {
            return res.json({ students: [] });
        }

        const eligibleIds = eligibleStudents.map(student => student.id);

        // Get existing scores for this session and term
        const { data: existingResults, error: resultsError } =
            await supabase
                .from("results")
                .select("id, student_id, ca1, ca2, ca3, ca4, examination, status")
                .eq("subject_id", subjectId)
                .eq("session_id", sessionId)
                .eq("term", term)
                .in("student_id", eligibleIds);

        if (resultsError) throw resultsError;

        const resultMap = new Map(
            existingResults.map(result => [
                String(result.student_id),
                result
            ])
        );

        const scoreSheet = eligibleStudents.map(student => {
            const existing = resultMap.get(String(student.id));

            return {
                id: student.id,
                full_name: student.full_name,
                admission_number: student.admission_number,
                ca1: existing ? existing.ca1 : "",
                ca2: existing ? existing.ca2 : "",
                ca3: existing ? existing.ca3 : "",
                ca4: existing ? existing.ca4 : "",
                examination: existing ? existing.examination : "",
                status: existing ? existing.status : "new"
            };
        });

        return res.json({
            students: scoreSheet
        });

    } catch (error) {
        console.error("LOAD RESULTS SCORE SHEET ERROR:", error);

        return res.status(500).json({
            message: "Unable to load the results score sheet."
        });
    }
});

 // ==========================================
 // RESULTS MANAGEMENT - SAVE STUDENT SCORES
 // ==========================================

app.post("/api/admin/results/save", verifyAdminAccess, async (req, res) => {
    try {
        const {
            classId,
            subjectId,
            sessionId,
            term,
            results
        } = req.body;

        const selectedClass = Number(classId);
        const selectedSubject = Number(subjectId);
        const selectedSession = Number(sessionId);

        if (
            !Number.isInteger(selectedClass) || selectedClass <= 0 ||
            !Number.isInteger(selectedSubject) || selectedSubject <= 0 ||
            !Number.isInteger(selectedSession) || selectedSession <= 0 ||
            !["First Term", "Second Term", "Third Term"].includes(term) ||
            !Array.isArray(results) ||
            results.length === 0
        ) {
            return res.status(400).json({
                message: "Invalid score submission."
            });
        }

        // Confirm subject belongs to class
        const { data: classSubject, error: classSubjectError } =
            await supabase
                .from("class_subjects")
                .select("subject_id")
                .eq("class_id", selectedClass)
                .eq("subject_id", selectedSubject)
                .maybeSingle();

        if (classSubjectError) throw classSubjectError;

        if (!classSubject) {
            return res.status(400).json({
                message: "This subject is not assigned to the selected class."
            });
        }

        // Confirm academic session exists
        const { data: session, error: sessionError } = await supabase
            .from("academic_sessions")
            .select("id")
            .eq("id", selectedSession)
            .maybeSingle();

        if (sessionError) throw sessionError;

        if (!session) {
            return res.status(404).json({
                message: "Academic session not found."
            });
        }

        const studentIds = results.map(row => Number(row.studentId));

        if (
            studentIds.some(id => !Number.isInteger(id) || id <= 0) ||
            new Set(studentIds).size !== studentIds.length
        ) {
            return res.status(400).json({
                message: "Invalid or duplicate student records."
            });
        }

        // Confirm students belong to selected class
        const { data: students, error: studentsError } = await supabase
            .from("students")
            .select("id")
            .eq("class_id", selectedClass)
            .in("id", studentIds);

        if (studentsError) throw studentsError;

        if (!students || students.length !== studentIds.length) {
            return res.status(400).json({
                message: "One or more students do not belong to this class."
            });
        }

        // Confirm every student selected this subject
        const { data: selections, error: selectionsError } =
            await supabase
                .from("student_subjects")
                .select("student_id")
                .eq("subject_id", selectedSubject)
                .in("student_id", studentIds);

        if (selectionsError) throw selectionsError;

        const selectedIds = new Set(
            selections.map(item => String(item.student_id))
        );

        if (studentIds.some(id => !selectedIds.has(String(id)))) {
            return res.status(400).json({
                message: "A student is not registered for this subject."
            });
        }

        // Validate all scores
        const scoreFields = {
            ca1: 10,
            ca2: 10,
            ca3: 10,
            ca4: 10,
            examination: 60
        };

        const rowsToSave = [];

        for (const row of results) {
            const scores = {};

            for (const [field, maximum] of Object.entries(scoreFields)) {
                const value = Number(row[field]);

                if (
                    row[field] === "" ||
                    row[field] === null ||
                    row[field] === undefined ||
                    !Number.isFinite(value) ||
                    value < 0 ||
                    value > maximum
                ) {
                    return res.status(400).json({
                        message: `Invalid ${field} score for student ID ${row.studentId}. Maximum allowed is ${maximum}.`
                    });
                }

                scores[field] = value;
            }

            rowsToSave.push({
                student_id: Number(row.studentId),
                subject_id: selectedSubject,
                session_id: selectedSession,
                term,
                ...scores,
                status: "pending"
            });
        }

        // Check whether any existing result has already been published
        const { data: existingResults, error: existingError } =
            await supabase
                .from("results")
                .select("student_id, status")
                .eq("subject_id", selectedSubject)
                .eq("session_id", selectedSession)
                .eq("term", term)
                .in("student_id", studentIds);

        if (existingError) throw existingError;

        const publishedResult = existingResults.find(
            result => result.status === "published"
        );

        if (publishedResult) {
            return res.status(409).json({
                message: "Some results have already been published. Published results cannot be edited."
            });
        }

        // Insert new scores or update existing pending scores
        const { data: savedResults, error: saveError } = await supabase
            .from("results")
            .upsert(rowsToSave, {
                onConflict: "student_id,subject_id,session_id,term"
            })
            .select();

        if (saveError) throw saveError;

        return res.json({
            message: "Student scores saved successfully as pending.",
            savedCount: savedResults.length
        });

    } catch (error) {
        console.error("SAVE STUDENT RESULTS ERROR:", error);

        return res.status(500).json({
            message: "Unable to save student scores."
        });
    }
});

 // ==========================================
 // RESULTS MANAGEMENT - PUBLISH RESULTS
 // ==========================================

app.put("/api/admin/results/publish", verifyAdminAccess, async (req, res) => {
    try {
        const { classId, subjectId, sessionId, term } = req.body;

        const selectedClass = Number(classId);
        const selectedSubject = Number(subjectId);
        const selectedSession = Number(sessionId);

        if (
            !Number.isInteger(selectedClass) || selectedClass <= 0 ||
            !Number.isInteger(selectedSubject) || selectedSubject <= 0 ||
            !Number.isInteger(selectedSession) || selectedSession <= 0 ||
            !["First Term", "Second Term", "Third Term"].includes(term)
        ) {
            return res.status(400).json({
                message: "Invalid publication details."
            });
        }

        // Confirm subject belongs to selected class
        const { data: classSubject, error: classSubjectError } =
            await supabase
                .from("class_subjects")
                .select("subject_id")
                .eq("class_id", selectedClass)
                .eq("subject_id", selectedSubject)
                .maybeSingle();

        if (classSubjectError) throw classSubjectError;

        if (!classSubject) {
            return res.status(400).json({
                message: "This subject is not assigned to the selected class."
            });
        }

        // Get students in the selected class
        const { data: students, error: studentsError } = await supabase
            .from("students")
            .select("id")
            .eq("class_id", selectedClass);

        if (studentsError) throw studentsError;

        if (!students || students.length === 0) {
            return res.status(404).json({
                message: "No students found in this class."
            });
        }

        const studentIds = students.map(student => student.id);

        // Find students who selected this subject
        const { data: selections, error: selectionsError } =
            await supabase
                .from("student_subjects")
                .select("student_id")
                .eq("subject_id", selectedSubject)
                .in("student_id", studentIds);

        if (selectionsError) throw selectionsError;

        const eligibleIds = selections.map(item => item.student_id);

        if (eligibleIds.length === 0) {
            return res.status(404).json({
                message: "No students are registered for this subject."
            });
        }

        // Find pending results for these students
        const { data: pendingResults, error: pendingError } =
            await supabase
                .from("results")
                .select("id")
                .eq("subject_id", selectedSubject)
                .eq("session_id", selectedSession)
                .eq("term", term)
                .eq("status", "pending")
                .in("student_id", eligibleIds);

        if (pendingError) throw pendingError;

        if (!pendingResults || pendingResults.length === 0) {
            return res.status(404).json({
                message: "There are no pending results to publish."
            });
        }

        const resultIds = pendingResults.map(result => result.id);

        // Publish pending results only
        const { data: publishedResults, error: publishError } =
            await supabase
                .from("results")
                .update({ status: "published" })
                .in("id", resultIds)
                .select("id");

        if (publishError) throw publishError;

        return res.json({
            message: "Results published successfully.",
            publishedCount: publishedResults.length
        });

    } catch (error) {
        console.error("PUBLISH RESULTS ERROR:", error);

        return res.status(500).json({
            message: "Unable to publish results."
        });
    }
});

// =====================================
// 5. START SERVER
// =====================================

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
