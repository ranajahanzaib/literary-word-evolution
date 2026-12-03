"use client";

import { useParams } from "next/navigation";
import { Suspense } from "react";
import AuthorProfile from "./profile";

export default function AuthorDetailPage() {
  return (
    <Suspense
      fallback={
        <main className="authors-page" id="top">
          <div className="authors-content">
            <p role="status">Loading author profile…</p>
          </div>
        </main>
      }
    >
      <AuthorRoute />
    </Suspense>
  );
}

function AuthorRoute() {
  const params = useParams<{ id: string }>();
  return <AuthorProfile id={params.id} />;
}
