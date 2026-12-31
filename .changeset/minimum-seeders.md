---
"comicarr": minor
---

Each torrent indexer now has a "Minimum seeders" setting, and so does "Search with Prowlarr". Automatic search never takes a torrent that the indexer lists with fewer seeders. Interactive Search still lists it with the reason, and you can take it anyway. A torrent without a number is not refused, and Usenet and GetComics are not affected. A new indexer starts at 1. The ones you have, and Prowlarr, start at 0, which refuses nothing.
