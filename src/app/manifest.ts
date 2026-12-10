import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Sorta",
    short_name: "Sorta",
    description: "A Trello-style ranking board for games, movies, shows, and more.",
    start_url: "/",
    display: "standalone",
    background_color: "#1d243d",
    theme_color: "#1d243d",
    icons: [
      { src: "/icon", sizes: "512x512", type: "image/png" },
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
