# Prototype Brief: Cutout Pose (หน้าหาย-แขนหาย)

QUESTION:   Is matching a missing facial expression or arm pose inside a live webcam cutout over art/memes immediately intuitive, funny, and replayable?
CORE VERB:  Align your face or arm into the cutout window and hold the target expression/pose before the shutter snaps.
THROWAWAY:  yes (default) — validates camera cutout alignment, MediaPipe Face+Pose scoring feel, and snapshot payoff before building a full game.
TIMEBOX:    45 min
KEEP IF:
  - A fresh player understands the cutout + target pose within ~30s unprompted.
  - Alignment feels responsive and fair (reaches >=70% match without fighting the detector).
  - The snapshot reveal at the end triggers laughter and makes the player want to replay or try a custom image.
KILL IF:
  - Lining up face/arm into the cutout feels frustrating or finicky.
  - Blendshape/pose detection feels random or unresponsive under normal webcam lighting.
  - The comedy/novelty wears off after 1-2 rounds even with varied cutouts.
RESULT:     2026-12-20 provisional — awaiting user webcam playtest (automated loop & console verified).
