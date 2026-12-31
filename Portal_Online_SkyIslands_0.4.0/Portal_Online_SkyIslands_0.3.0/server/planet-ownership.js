// Server-side access policy for community-created models in Portal planets.
export function canPlaceCommunityModel({
  actorId,
  planetOwnerId,
  modelOwnerId,
  modelStatus,
  allowCommunityModels = false
} = {}) {
  if (!actorId || !planetOwnerId || !modelOwnerId) return false;

  // Planet owners can use their own private drafts on their own planet.
  if (actorId === planetOwnerId && modelOwnerId === actorId) return true;

  // Planet owners can curate approved community assets on their own planet.
  if (actorId === planetOwnerId) return modelStatus === 'approved';

  // Other users may add only their own approved model, and only after the
  // planet owner explicitly enables community models.
  return actorId === modelOwnerId
    && modelStatus === 'approved'
    && allowCommunityModels === true;
}
