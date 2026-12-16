module.exports = {
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null }) }) }),
  }),
  auth: { getUser: () => Promise.resolve({ data: { user: null } }) },
};
