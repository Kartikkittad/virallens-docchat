import Link from "next/link";

const points = [
  ["Every answer shows its source", "Click a citation to read the exact passage, with document, version and page."],
  ["Says so when it doesn't know", "If your documents don't contain the answer, you'll be told rather than given a guess."],
  ["New versions replace old ones", "Upload a newer version and answers come only from it, immediately."],
  ["Private, and deletable", "Only you can see your documents. Deleting removes the file, its index and answers built from it."],
];

export default function Home() {
  return (
    <main className="mx-auto flex min-h-full max-w-4xl flex-col px-6 py-10">
      <header className="flex items-center justify-between">
        <span className="text-lg font-semibold tracking-tight">DocChat</span>
        <nav className="flex gap-3 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 hover:bg-stone-100">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-lg bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-700">
            Get started
          </Link>
        </nav>
      </header>
      <section className="mt-24">
        <h1 className="max-w-2xl text-4xl font-semibold tracking-tight sm:text-5xl">
          Ask your documents. Check every answer.
        </h1>
        <p className="mt-5 max-w-xl text-lg text-stone-600">
          Upload contracts, policies, manuals and reports, including long PDFs full of tables, and ask questions in plain language.
        </p>
        <Link href="/signup" className="mt-8 inline-block rounded-lg bg-indigo-600 px-5 py-3 font-medium text-white hover:bg-indigo-700">
          Create a free account
        </Link>
      </section>
      <section className="mt-20 grid gap-4 sm:grid-cols-2">
        {points.map(([t, d]) => (
          <div key={t} className="rounded-xl border border-stone-200 bg-white p-5">
            <h2 className="font-medium">{t}</h2>
            <p className="mt-1 text-sm text-stone-600">{d}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
