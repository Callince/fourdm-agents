import { redirect } from "next/navigation";
import { getAuth } from "@/server/auth";
export const dynamic = "force-dynamic";
export default async function Home() {
  redirect((await getAuth()) ? "/overview" : "/api/auth/auto");
}
