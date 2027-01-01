// Server-side access policy for community-created models in Portal planets.
export function canPlaceCommunityModel({
  actorId,
  planetOwnerId,
  modelOwnerId,
  modelStatus,
  allowCommunityModels = false
} = {}) {
  if (!actorId || !planetOwnerId || !modelOwnerId) return false;

  // A model must pass moderation before it can appear in any public planet.
  if (modelStatus !== 'approved') return false;

  // Planet owners can curate approved community assets on their own planet.
  if (actorId === planetOwnerId) return modelStatus === 'approved';

  // Other users may add only their own approved model, and only after the
  // planet owner explicitly enables community models.
  return actorId === modelOwnerId
    && modelStatus === 'approved'
    && allowCommunityModels === true;
}


/** Only the account owner can equip their own approved animated human character. */
export function canEquipImportedCharacter({
  actorId, modelOwnerId, modelStatus, category, animationCount
} = {}) {
  return Boolean(actorId && modelOwnerId && actorId === modelOwnerId
    && modelStatus === 'approved'
    && category === 'character'
    && Number.isSafeInteger(Number(animationCount))
    && Number(animationCount) > 0);
}
