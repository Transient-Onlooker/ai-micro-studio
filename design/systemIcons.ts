import {SpeakerHighIcon as SpeakerHigh} from "@phosphor-icons/react/dist/csr/SpeakerHigh";
import {SpeakerLowIcon as SpeakerLow} from "@phosphor-icons/react/dist/csr/SpeakerLow";
import {SpeakerSlashIcon as SpeakerSlash} from "@phosphor-icons/react/dist/csr/SpeakerSlash";
import {PlayPauseIcon as PlayPause} from "@phosphor-icons/react/dist/csr/PlayPause";
import {SkipBackIcon as SkipBack} from "@phosphor-icons/react/dist/csr/SkipBack";
import {SkipForwardIcon as SkipForward} from "@phosphor-icons/react/dist/csr/SkipForward";
import {SunIcon as Sun} from "@phosphor-icons/react/dist/csr/Sun";
import {SunDimIcon as SunDim} from "@phosphor-icons/react/dist/csr/SunDim";
import {ArrowUpIcon as ArrowUp} from "@phosphor-icons/react/dist/csr/ArrowUp";
import {ArrowDownIcon as ArrowDown} from "@phosphor-icons/react/dist/csr/ArrowDown";
import {ArrowLeftIcon as ArrowLeft} from "@phosphor-icons/react/dist/csr/ArrowLeft";
import {ArrowRightIcon as ArrowRight} from "@phosphor-icons/react/dist/csr/ArrowRight";
import {LockSimpleIcon as LockSimple} from "@phosphor-icons/react/dist/csr/LockSimple";
import {CameraIcon as Camera} from "@phosphor-icons/react/dist/csr/Camera";
import {MoonIcon as Moon} from "@phosphor-icons/react/dist/csr/Moon";

export const systemIcons: Record<string,typeof SpeakerHigh> = {
  "vol+": SpeakerHigh,
  "vol-": SpeakerLow,
  "mute": SpeakerSlash,
  "play-pause": PlayPause,
  "previous": SkipBack,
  "next": SkipForward,
  "bright+": Sun,
  "bright-": SunDim,
  "wheel-up": ArrowUp,
  "wheel-down": ArrowDown,
  "wheel-left": ArrowLeft,
  "wheel-right": ArrowRight,
  "lock-win": LockSimple,
  "shot-win": Camera,
  "lock-mac": LockSimple,
  "shot-mac": Camera,
  "sleep": Moon,
};
