#!/usr/bin/env bash
# Tiny test library into $1: two films and a show (provider IDs in folder names and NFO files, no internet needed),
# an album with MusicBrainz tags, and a track without any (it can only match by its file).
set -euo pipefail
OUT=$1
export PATH=$(cd "$(dirname "$0")/../../tools" && pwd):$PATH
FF="ffmpeg -loglevel error -y"
vid() { mkdir -p "$(dirname "$1")"; $FF -f lavfi -i testsrc=duration=600:size=64x48:rate=1 -c:v libx264 -preset ultrafast "$1"; }
rm -rf "$OUT"; mkdir -p "$OUT"
vid "$OUT/movies/The Matrix (1999) [tmdbid-603]/The Matrix (1999).mkv"
echo '<movie><title>The Matrix</title><year>1999</year><uniqueid type="tmdb" default="true">603</uniqueid><uniqueid type="imdb">tt0133093</uniqueid></movie>' \
  > "$OUT/movies/The Matrix (1999) [tmdbid-603]/The Matrix (1999).nfo"
vid "$OUT/movies/Big Buck Bunny (2008) [imdbid-tt1254207]/Big Buck Bunny (2008).mkv"
echo '<movie><title>Big Buck Bunny</title><year>2008</year><uniqueid type="imdb" default="true">tt1254207</uniqueid></movie>' \
  > "$OUT/movies/Big Buck Bunny (2008) [imdbid-tt1254207]/Big Buck Bunny (2008).nfo"
S="$OUT/tv/Test Show (2011) [tvdbid-900001]"
for e in 1 2 3; do vid "$S/Season 01/Test Show S01E0$e.mkv"; done
echo '<tvshow><title>Test Show</title><year>2011</year><uniqueid type="tvdb" default="true">900001</uniqueid><uniqueid type="tmdb">900002</uniqueid></tvshow>' > "$S/tvshow.nfo"
A="$OUT/music/Test Artist/Test Album"
mkdir -p "$A"
for n in 1 2 3; do
  $FF -f lavfi -i sine=frequency=$((300 + n * 100)):duration=30 -c:a flac -metadata title="Song $n" -metadata artist="Test Artist" \
    -metadata album_artist="Test Artist" -metadata album="Test Album" -metadata track=$n \
    -metadata MUSICBRAINZ_TRACKID=1111111$n-1111-4111-8111-111111111111 -metadata MUSICBRAINZ_RELEASETRACKID=5555555$n-5555-4555-8555-555555555555 \
    -metadata MUSICBRAINZ_ALBUMID=22222222-2222-4222-8222-222222222222 -metadata MUSICBRAINZ_ARTISTID=33333333-3333-4333-8333-333333333333 \
    -metadata MUSICBRAINZ_ALBUMARTISTID=33333333-3333-4333-8333-333333333333 "$A/0$n - Song $n.flac"
done
$FF -f lavfi -i sine=frequency=800:duration=30 -c:a flac -metadata title="Song 4" -metadata artist="Test Artist" \
  -metadata album_artist="Test Artist" -metadata album="Test Album" -metadata track=4 "$A/04 - Song 4.flac"
