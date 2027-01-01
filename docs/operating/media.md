Media
=====

What a local account uploads — an avatar, a header, a post's attachments —
is stored where and how Mastodon stores it, in the same columns and under
the same object keys, so that a Mastodon booted on the database and the
bucket serves the same files. Remote media is not cached: remote avatars,
headers, custom emojis and post attachments load from the servers they came
from, which see the reader's address, and stop loading when those servers
drop them. A remote GIF is given to clients as an `image`, not a `gifv`: no
copy means no MP4 made of it, and a video player does not play a GIF. See the
recorded divergence `remote-account-images-not-downloaded`.


Avatars and headers
-------------------

`PATCH /api/v1/accounts/update_credentials` and `PATCH /api/v1/profile`
take an `avatar` and a `header` as `Account::Avatar` and `Account::Header`
do:

 -  Only `image/jpeg`, `image/png`, `image/gif` and `image/webp`, each under
    8 MB. Anything else is refused with Mastodon's messages, for example
    “Validation failed: Avatar content type is invalid, Avatar is invalid”,
    and nothing in the request is saved.
 -  Bytes that are no image of those types are refused too, as Mastodon
    refuses a file its geometry parser cannot read, rather than stored under
    the type the client claimed for them. What is stored is re-encoded, and
    its content type is the one read from the bytes.
 -  An image over 33,177,600 pixels (7680×4320), or a GIF over 921,600, is
    refused before it is decoded, with a 422 such as “11500x11500 images
    are not supported”, as `Attachmentable#check_image_dimension` refuses
    it.
 -  An avatar is cropped to 400×400, and a header shrunk to at most
    750,000 pixels (1500×500), turned upright and without its metadata.
 -  A GIF keeps its animation: ffmpeg shrinks it as Mastodon's
    `LazyThumbnail` does, never enlarging it, an avatar cropped square, at
    most 60 frames a second and 3,000 frames, in a 32-colour palette. Its
    first frame is kept as a PNG in the `static` style beside it
    (`accounts/avatars/…/static/<name>.png`), and `avatar_static` and
    `header_static` name that; any other image is its own static one.
 -  `avatar_description` and `header_description` are saved, up to 150
    characters each.

The body of these two requests may be up to 17 MB, room for both images.

An account without an avatar or header of its own is given
`/avatars/original/missing.png` or `/headers/original/missing.png`, which the
server has itself, as Mastodon has them in its *public/*: nothing has to be put
in the bucket. The web client does not show either: it draws the first letter
of the handle in the place of an avatar that is not set or does not load, and
leaves out a header that is not or does not. An account's `has_avatar` and
`has_header`, which Mastodon's does not have, are false where the picture is the
default one, for other clients to do the same.


Media uploads
-------------

`POST /api/v1/media` and `POST /api/v2/media` take a `file`, a
`description` (up to 10,000 characters), a `focus` (`"x,y"`) and, for audio
and video only, a `thumbnail`. `PUT /api/v1/media/:id` takes the last three.

### What is taken

Mastodon's `IMAGE_MIME_TYPES`, `VIDEO_MIME_TYPES` and `AUDIO_MIME_TYPES`,
the ones the instance API lists, and nothing else: “Validation failed: File
content type is invalid, File is invalid”. An image must be under 16 MB, and
a video or audio file under 99 MB; a GIF counts as an image. A thumbnail must
be one of the image types, under 16 MB, and is refused for anything but
audio and video (“Thumbnail must be blank”). The body of an upload may be up
to 116 MB, room for both at their limits, and of an update 17 MB.

Before anything is processed, as Mastodon's callbacks raise:

 -  an image over 33,177,600 pixels, or a GIF over 921,600, is refused
    (“1920x1080 GIF files are not supported”);
 -  a video over 3840×2160 pixels or 120 frames a second is refused
    (“150fps videos are not supported”), and one with no video stream too.

Bytes that are no image the build can read are refused (“File
Paperclip::Errors::NotIdentifiedByImageMagickError”) rather than stored
under the type the client claimed. HEIC, HEIF and AVIF are not accepted, as
Mastodon has refused them since 4.7.4; one declared as another image type
fails processing, answered with a 500 and “Error processing thumbnail for
uploaded media”, as is a video or audio file ffmpeg cannot read.

ffmpeg and ffprobe read an upload from its file alone
(`-protocol_whitelist file`), and only with the demuxers of the video and
audio types accepted (`-format_whitelist`). A file is taken for the type its
uploader declared, so without that a playlist or concat script sent as
`video/mp4` would have ffmpeg fetch other URLs or read local files.

Both must be installed and on the server's `PATH`. Without them video, audio
and animated GIF uploads fail as files ffmpeg cannot read do, and the log has
the error “could not run ffprobe; is it installed and on PATH?”, or the same
of ffmpeg.

### How it is processed

 -  An image is turned upright, shrunk to at most 8,294,400 pixels and
    re-encoded without its metadata; its small style is the same image at
    230,400 pixels, in the same format, and the blurhash is made from it.
 -  A still GIF stays an image and is kept as it came, for its small style
    too, as `GifTranscoder` leaves it. An animated GIF becomes a `gifv`: an
    MP4, with a PNG of its first frame as its small style.
 -  A video is transcoded to H.264 MP4, or only remuxed when it already is
    H.264 with AAC or no sound in 4:2:0, at `Transcoder`'s bitrate. Its small
    style is a PNG of its first frame, fitted within 640×640. A video with no
    sound is a `gifv`.
 -  Audio is transcoded to MP3. Its cover art, when it has one, becomes its
    thumbnail.
 -  A thumbnail, uploaded or cover art, is shrunk to 230,400 pixels and gives
    the attachment its blurhash, `meta.small`, and `meta.colors`: the
    background, foreground and accent colours of `ColorExtractor`.

The web client draws an image in a post, and in a profile's media grid,
from both: it gives the browser the original and the small style with
their widths from `meta`, and the width the image is drawn at, as
Mastodon's `MediaGalleryItem` does, so a 2× or 3× screen loads the
original rather than the small style stretched. Mastodon gives the box's
width; Eunha gives the width the image is drawn at once cropped to fill
the box, which is wider for a wide image in a square or tall box.

A notification of something done to a post, as a like or a repost is, shows who
did it, the start of the post's text and its media, without the post's buttons;
a mention, a quote or a new post is drawn whole. In both, the media is one small
square at the right edge, and so is that of a post it quotes: the first picture,
with how many more there are. Pressing it opens the viewer, which also plays a
video. In a post drawn whole, audio keeps its player, and a file of an unknown
kind its link.

A post that streamed in is counted by **Show new posts**, which appears once the
avatars it shows have loaded, or after three seconds without them, and goes in
above what is on screen once its own pictures have, or as long after. While the
button is up, the avatars, custom emoji and media of the first posts behind it
load, about a windowful, at most every two seconds and only while the page is
visible. Pressing it puts the posts in at once if those are here, and otherwise
after at most 0.3 seconds, with the rest filling in after. Media behind a cover
is not fetched until it is shown.

`meta.original` is `image_geometry` for an image and `video_metadata` for
the rest — width, height, the frame rate as Ruby writes a rational
(`"30/1"`), duration and bitrate — read from the uploaded file for a video
and from the transcoded one for a gifv or audio, as Mastodon's memoised
reads leave them.

### When it is processed

`/api/v1/media` processes everything before it answers, 200, and records the
attachment `complete` (`processing` 2). `/api/v2/media` does the same for
images and GIFs, but leaves video and audio to the media queue
(`eunha.media_processing_jobs`): the original is kept as it came, under the
name it will keep, a video's small style is made at once, and the
attachment is recorded `queued` (0) and answered with 202 and no `url`. The
queue marks it `in_progress` (1) while it transcodes, then `complete`, or
`failed` (3) once its attempts are spent.

`GET` and `PUT /api/v1/media/:id` answer 206 while an attachment is not
complete, and 422 with “Error processing thumbnail for uploaded media” once
its processing has failed. A status cannot attach one that is not complete.
`DELETE /api/v1/media/:id` answers `{}`.

### Where the files are

As Paperclip names them: `media_attachments/files/<id>/original/<name>`,
where the name is sixteen hex digits and the type's extension, and the small
style at `…/small/` under the same name, or with `.png` for a GIF or a video.
A thumbnail is kept at `media_attachments/thumbnails/<id>/original/<name>`,
and `preview_url` is the thumbnail when there is one, else the small style;
audio has no small style. Deleting an attachment, or the post it belongs to,
deletes all of them.

Uploads Eunha stored before it named files this way kept the small style at
`…/small/small.<ext>` beside an `original.<ext>`, and recorded that name as
the thumbnail. Eunha still finds those previews there; Mastodon looks for a
thumbnail under `thumbnails/` and finds none.
