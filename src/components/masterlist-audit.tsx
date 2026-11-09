'use client';

import { useState, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { 
    Loader2, 
    FileSpreadsheet,
    Users,
    ClipboardList
} from "lucide-react";
import { collection, getDocs, query, where, limit } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import type { UserProfile, Doctor } from "@/lib/types";
import * as XLSX from 'xlsx';
import { useToast } from "@/hooks/use-toast";
import { MANAGER_TEAMS } from "@/lib/admins";
import { managers } from "@/lib/managers";
import { USER_DATA_MAP } from "@/lib/user-data";
import { format } from "date-fns";

export function MasterlistAudit({ 
    userProfiles 
}: { 
    userProfiles: Record<string, UserProfile>
}) {
    const [selectedManagerId, setSelectedManagerId] = useState<string>("");
    const [loading, setLoading] = useState(false);
    const [progress, setProgress] = useState(0);
    const { toast } = useToast();

    const handleGenerateMasterlist = async () => {
        if (!db || !selectedManagerId) {
            toast({ variant: "destructive", title: "Selection Required", description: "Please select a territory first." });
            return;
        }

        setLoading(true);
        setProgress(0);
        
        try {
            const allPmrIds = new Set<string>();
            if (selectedManagerId === "all") {
                Object.values(MANAGER_TEAMS).forEach(team => team.forEach(id => allPmrIds.add(id)));
                Object.values(userProfiles).forEach(p => {
                    if (p.managerId && p.managerId !== 'none') allPmrIds.add(p.userId);
                });
            } else {
                const teamIds = MANAGER_TEAMS[selectedManagerId] || [];
                const dynamicIds = Object.values(userProfiles)
                    .filter(p => p.managerId === selectedManagerId)
                    .map(p => p.userId);
                teamIds.forEach(id => allPmrIds.add(id));
                dynamicIds.forEach(id => allPmrIds.add(id));
            }

            const targetUserIds = Array.from(allPmrIds);
            if (targetUserIds.length === 0) {
                toast({ variant: "destructive", title: "No PMRs Found", description: "No representatives assigned to the selected territory." });
                setLoading(false);
                return;
            }

            const excelRows: any[] = [];
            // BATCH PROCESSING: 30 users at once for ultra-fast aggregation
            const BATCH_SIZE = 30;

            for (let i = 0; i < targetUserIds.length; i += BATCH_SIZE) {
                const batch = targetUserIds.slice(i, i + BATCH_SIZE);
                
                const doctorsSnap = await getDocs(query(
                    collection(db!, "doctors"), 
                    where("userId", "in", batch), 
                    limit(10000)
                ));

                doctorsSnap.docs.forEach(doc => {
                    const data = doc.data() as Doctor;
                    const uid = data.userId;
                    const profile = userProfiles[uid];
                    const meta = USER_DATA_MAP[uid];
                    
                    const pmrName = profile ? `${profile.lastName}, ${profile.firstName}` : meta ? `${meta.lastName}, ${meta.firstName}` : "Unknown User";
                    const pmrCode = profile?.code || meta?.code || "PMR";

                    let pmrManagerName = "Unassigned";
                    const mId = profile?.managerId || Object.keys(MANAGER_TEAMS).find(m => (MANAGER_TEAMS[m] || []).includes(uid));
                    const hManager = managers.find(m => m.uid === mId);
                    pmrManagerName = hManager ? hManager.name : (mId || "DSM Assigned");

                    const location = [data.municipality, data.province].filter(Boolean).join(", ") || "N/A";

                    excelRows.push({
                        "District Manager": pmrManagerName,
                        "PMR Code": pmrCode,
                        "Representative": pmrName,
                        "Name": `${data.firstName || ""} ${data.lastName || ""}`.trim(),
                        "Medical Specialty": data.specialty || "—",
                        "Location": location,
                        "Frequency": data.frequency || "—"
                    });
                });

                setProgress(Math.round((Math.min(i + BATCH_SIZE, targetUserIds.length) / targetUserIds.length) * 100));
            }

            if (excelRows.length === 0) {
                toast({ variant: "destructive", title: "No Records Found", description: "No doctor masterlist records matched your criteria." });
                setLoading(false);
                return;
            }

            excelRows.sort((a, b) => a["District Manager"].localeCompare(b["District Manager"]) || a["Representative"].localeCompare(b["Representative"]));

            const ws = XLSX.utils.json_to_sheet(excelRows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "Masterlist Audit");
            
            const territoryName = selectedManagerId === "all" ? "Global" : (managers.find(m => m.uid === selectedManagerId)?.name || "Territory");
            const fileName = `Masterlist_Audit_${territoryName.replace(/\s+/g, '_')}_${format(new Date(), 'yyyyMMdd')}.xlsx`;
            XLSX.writeFile(wb, fileName);

            toast({ title: "Data Exported", description: `Extracted ${excelRows.length} doctor records.` });

        } catch (error: any) {
            console.error("Masterlist Audit Error:", error);
            toast({ variant: "destructive", title: "Export Failed", description: "An error occurred while compiling the masterlist data." });
        } finally {
            setLoading(false);
            setProgress(0);
        }
    };

    return (
        <Card className="max-w-3xl w-full border-2 shadow-lg rounded-2xl overflow-hidden mx-auto mt-8">
            <CardHeader className="bg-muted/30 border-b-2 py-10 text-center">
                <div className="mx-auto bg-primary/10 w-16 h-16 rounded-full flex items-center justify-center mb-4">
                    <ClipboardList className="w-8 h-8 text-primary" />
                </div>
                <CardTitle className="text-3xl font-black font-headline text-primary tracking-tight">
                    Territory Masterlist Compiler
                </CardTitle>
                <CardDescription className="text-base mt-2">
                    Generate a consolidated list of all doctors across assigned territories.
                </CardDescription>
            </CardHeader>
            <CardContent className="p-10 space-y-8">
                <div className="space-y-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                        <Users className="w-3 h-3" /> Target District
                    </p>
                    <Select value={selectedManagerId} onValueChange={setSelectedManagerId}>
                        <SelectTrigger className="h-12 font-headline border-2 rounded-xl bg-muted/30">
                            <SelectValue placeholder="Select Territory" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All District Units (Global)</SelectItem>
                            {managers.map(m => (
                                <SelectItem key={m.uid} value={m.uid}>
                                    {m.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>

                <div className="space-y-4 pt-4">
                    <Button 
                        onClick={handleGenerateMasterlist} 
                        disabled={loading || !selectedManagerId} 
                        size="lg"
                        className="w-full h-20 text-xl font-black font-headline rounded-2xl shadow-xl transition-all active:scale-95 group"
                    >
                        {loading ? (
                            <><Loader2 className="mr-3 h-6 w-6 animate-spin" /> Batch Processing...</>
                        ) : (
                            <><FileSpreadsheet className="mr-3 h-6 w-6 group-hover:scale-110 transition-transform" /> Compile Masterlist (.xlsx)</>
                        )}
                    </Button>
                    
                    {loading && (
                        <div className="space-y-2 animate-in fade-in slide-in-from-top-2 duration-300">
                            <div className="flex justify-between text-[10px] font-black uppercase tracking-widest text-primary">
                                <span>Scanning Organization Records</span>
                                <span>{progress}%</span>
                            </div>
                            <Progress value={progress} className="h-2" />
                        </div>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
