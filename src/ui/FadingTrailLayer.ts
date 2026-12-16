/**
 * A PathLayer whose vertices carry timestamps and fade out with age, drawn
 * entirely on the GPU so the trail animates smoothly between snapshots.
 *
 * This is a trimmed-down WebGL-only version of deck.gl's TripsLayer
 * (MIT, © vis.gl contributors). Using it lets us drop @deck.gl/geo-layers,
 * whose 3D-tiles/glTF loader dependencies pull in packages with open security
 * advisories that this app never needs.
 */
import type { DefaultProps } from '@deck.gl/core';
import { PathLayer, type PathLayerProps } from '@deck.gl/layers';

const uniformBlock = /* glsl */ `\
layout(std140) uniform trailUniforms {
  float trailLength;
  float currentTime;
} trail;
`;

const trailUniforms = {
  name: 'trail',
  vs: uniformBlock,
  fs: uniformBlock,
  uniformTypes: { trailLength: 'f32', currentTime: 'f32' },
} as const;

const inject = {
  'vs:#decl': /* glsl */ `\
in float instanceTimestamps;
in float instanceNextTimestamps;
out float vTime;
`,
  // Interpolate the timestamp along each segment.
  'vs:#main-end': /* glsl */ `\
vTime = instanceTimestamps + (instanceNextTimestamps - instanceTimestamps) * vPathPosition.y / vPathLength;
`,
  'fs:#decl': /* glsl */ `\
in float vTime;
`,
  // Hide anything newer than "now" or older than the trail, fade the rest.
  'fs:DECKGL_FILTER_COLOR': /* glsl */ `\
if (vTime > trail.currentTime || vTime < trail.currentTime - trail.trailLength) {
  discard;
}
color.a *= 1.0 - (trail.currentTime - vTime) / trail.trailLength;
`,
};

type ExtraProps<D> = {
  /** Current time, in the same units as the timestamps. */
  currentTime?: number;
  /** How long a point stays visible before fully fading. */
  trailLength?: number;
  getTimestamps?: (d: D) => number[];
};

export type FadingTrailLayerProps<D = unknown> = PathLayerProps<D> & ExtraProps<D>;

const defaultProps: DefaultProps<FadingTrailLayerProps> = {
  currentTime: { type: 'number', value: 0, min: 0 },
  trailLength: { type: 'number', value: 120, min: 0 },
  getTimestamps: { type: 'accessor', value: () => [] },
};

export class FadingTrailLayer<D = unknown> extends PathLayer<D, Required<ExtraProps<D>>> {
  static override layerName = 'FadingTrailLayer';
  static override defaultProps = defaultProps;

  override getShaders() {
    const shaders = super.getShaders();
    return { ...shaders, inject, modules: [...shaders.modules, trailUniforms] };
  }

  override initializeState() {
    super.initializeState();
    this.getAttributeManager()!.addInstanced({
      timestamps: {
        size: 1,
        accessor: 'getTimestamps',
        shaderAttributes: {
          instanceTimestamps: { vertexOffset: 0 },
          instanceNextTimestamps: { vertexOffset: 1 },
        },
      },
    });
  }

  override draw(params: Parameters<PathLayer['draw']>[0]) {
    const { trailLength, currentTime } = this.props;
    this.state.model!.shaderInputs.setProps({ trail: { trailLength, currentTime } });
    super.draw(params);
  }
}
