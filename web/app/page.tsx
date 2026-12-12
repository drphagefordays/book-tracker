import { BookRadarWorkspace } from "@/components/book-radar-workspace"
import { loadInitialRadarData } from "@/lib/data"

export default async function HomePage() {
  const { authorsData, tasteData, booksData, runsData, discoveryHints, themesData } =
    await loadInitialRadarData()

  return (
    <BookRadarWorkspace
      initialAuthors={authorsData}
      initialTaste={tasteData}
      initialBooks={booksData}
      initialRuns={runsData}
      discoveryHints={discoveryHints}
      themesData={themesData}
    />
  )
}
