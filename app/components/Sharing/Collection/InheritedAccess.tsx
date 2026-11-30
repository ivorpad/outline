import { observer } from "mobx-react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import styled from "styled-components";
import { s } from "@shared/styles";
import type Collection from "~/models/Collection";
import useStores from "~/hooks/useStores";

type Props = {
  /** The nested collection whose access comes from its parent. */
  collection: Collection;
};

/**
 * Fork: a note that access to a nested collection is inherited from its
 * parent, with a link to the parent when the user can see it. See FORK.md.
 */
export const InheritedFrom = observer(function InheritedFrom({
  collection,
}: Props) {
  const { t } = useTranslation();
  const { collections } = useStores();
  const parentId = collection.parentCollectionId;
  const parent = parentId ? collections.get(parentId) : undefined;

  if (!parentId) {
    return null;
  }

  if (!parent) {
    return <>{t("Inherited from the parent collection")}</>;
  }

  return (
    <Trans
      defaults="Inherited from <link>{{ collectionName }}</link>"
      values={{ collectionName: parent.displayName }}
      components={{ link: <UnderlinedLink to={parent.path} /> }}
    />
  );
});

const UnderlinedLink = styled(Link)`
  color: ${s("textTertiary")};
  text-decoration: underline;
`;
