import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Spinner } from "./components/ui";

const Home = lazy(() => import("./pages/Home"));
const Library = lazy(() => import("./pages/Library"));
const Browse = lazy(() => import("./pages/Browse"));
const SourceBrowse = lazy(() => import("./pages/SourceBrowse"));
const AniListBrowse = lazy(() => import("./pages/AniListBrowse"));
const AniListDetails = lazy(() => import("./pages/AniListDetails"));
const Sources = lazy(() => import("./pages/Sources"));
const Downloads = lazy(() => import("./pages/Downloads"));
const History = lazy(() => import("./pages/History"));
const Settings = lazy(() => import("./pages/Settings"));
const MangaDetails = lazy(() => import("./pages/MangaDetails"));
const Reader = lazy(() => import("./reader/Reader"));

export default function App() {
  return (
    <Routes>
      <Route
        path="/read/:chapterId"
        element={
          <Suspense fallback={<div className="flex h-full items-center justify-center bg-black"><Spinner /></div>}>
            <Reader />
          </Suspense>
        }
      />
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="library" element={<Library />} />
        <Route path="browse" element={<Browse />} />
        <Route path="browse/anilist" element={<AniListBrowse />} />
        <Route path="browse/:sourceId" element={<SourceBrowse />} />
        <Route path="sources" element={<Sources />} />
        <Route path="downloads" element={<Downloads />} />
        <Route path="history" element={<History />} />
        <Route path="settings" element={<Settings />} />
        <Route path="manga/:id" element={<MangaDetails />} />
        <Route path="anilist/:id" element={<AniListDetails />} />
      </Route>
    </Routes>
  );
}
