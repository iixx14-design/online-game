import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone as cloneSkinnedModel, retargetClip } from "three/addons/utils/SkeletonUtils.js";

// One same-origin module bundle shared by the Nexus and planetary renderers.
export { THREE, GLTFLoader, KTX2Loader, MeshoptDecoder, cloneSkinnedModel, retargetClip };
